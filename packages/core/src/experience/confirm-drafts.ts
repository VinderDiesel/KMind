import {
  PERSONAL_EXPERIENCE_PROJECT,
  type KnowledgeAsset,
} from '@kmind/shared';
import type { Vault } from '../storage/vault.js';
import type { SqliteStore } from '../storage/sqlite-store.js';
import { MarkdownStore } from '../storage/markdown-store.js';
import { pushPersonalGitSync } from './sync.js';
import {
  assessPatternContract,
  extractPatternSections,
  isActionableVerification,
  isPatternTransferableType,
  patternMetadataFromContent,
} from './pattern-contract.js';
import { assessCaptureQuality } from '../compiler/capture-quality.js';
import { collectWriteConflicts } from '../compiler/write-value.js';

export interface ConfirmDraftsResult {
  published: string[];
  skipped: number;
  /** Drafts refused promotion due to missing pattern contract. */
  rejected: Array<{ id: string; reasons: string[] }>;
  pushed: boolean;
  pushMessage?: string;
}

/**
 * Publish personal experience draft cards (status draft → reviewed),
 * then optionally push the personal experience git remote.
 * Transferable pattern types must pass 适用场景 / 适用边界 / 可核对验证，且不得与已有卡重复。
 */
export async function confirmExperienceDrafts(
  vault: Vault,
  store: SqliteStore,
  options: {
    /** Only cards with timestamp on this UTC date (YYYY-MM-DD). */
    date?: string;
    /** When true, push after publish if sync configured. */
    push?: boolean;
    ids?: string[];
  } = {},
): Promise<ConfirmDraftsResult> {
  const assets = await store.queryAssets({
    project: PERSONAL_EXPERIENCE_PROJECT,
    status: 'draft',
    limit: 100_000,
  });

  const md = new MarkdownStore(vault.knowledgeDir);
  const published: string[] = [];
  const rejected: Array<{ id: string; reasons: string[] }> = [];
  let skipped = 0;
  const idSet = options.ids?.length ? new Set(options.ids) : null;
  const day = options.date;
  const peers = await store.queryAssets({
    project: PERSONAL_EXPERIENCE_PROJECT,
    limit: 200,
  });

  for (const asset of assets) {
    if (idSet && !idSet.has(asset.id)) {
      skipped += 1;
      continue;
    }
    if (day && !asset.timestamp.startsWith(day)) {
      skipped += 1;
      continue;
    }

    const quality = assessCaptureQuality(asset.body, asset.type, {
      title: asset.title,
      related: asset.related,
      links: asset.links,
      incremental: false,
      personalPattern: isPatternTransferableType(asset.type),
    });
    const reasons = [...quality.reasons];
    if (isPatternTransferableType(asset.type)) {
      const contract = assessPatternContract(asset.body, asset.type);
      reasons.push(...contract.reasons);
      const verification = extractPatternSections(asset.body).verification;
      if (!isActionableVerification(verification)) {
        reasons.push('晋升前「## 验证方式」须写可核对的命令、指标或前后对比');
      }
    }
    reasons.push(
      ...(await collectWriteConflicts(store, peers, {
        title: asset.title,
        body: asset.body,
        project: PERSONAL_EXPERIENCE_PROJECT,
        links: asset.links,
        ignoreId: asset.id,
      })),
    );
    if (reasons.length > 0) {
      rejected.push({ id: asset.id, reasons: [...new Set(reasons)] });
      skipped += 1;
      continue;
    }

    const patternMeta = patternMetadataFromContent(asset.body, asset.type);
    const next: KnowledgeAsset = {
      ...asset,
      status: 'reviewed',
      metadata: {
        ...asset.metadata,
        ...patternMeta,
      },
    };
    await md.write(next);
    await store.upsertAsset(next);
    published.push(next.id);
  }

  let pushed = false;
  let pushMessage: string | undefined;
  const config = await vault.getConfig();
  const shouldPush =
    options.push === true ||
    (options.push !== false &&
      config.experience.sync.pushAfterDigestConfirm === true &&
      config.experience.sync.enabled === true);

  if (shouldPush && published.length > 0) {
    try {
      const result = await pushPersonalGitSync(vault);
      pushed = result.ok;
      pushMessage = result.message;
    } catch (err) {
      pushMessage = err instanceof Error ? err.message : String(err);
    }
  }

  return { published, skipped, rejected, pushed, pushMessage };
}
