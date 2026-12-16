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
  isPatternTransferableType,
  patternMetadataFromContent,
} from './pattern-contract.js';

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
 * Transferable pattern types must pass 适用场景 / 适用边界 before promote.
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

  for (const asset of assets) {
    if (idSet && !idSet.has(asset.id)) {
      skipped += 1;
      continue;
    }
    if (day && !asset.timestamp.startsWith(day)) {
      skipped += 1;
      continue;
    }

    if (isPatternTransferableType(asset.type)) {
      const contract = assessPatternContract(asset.body, asset.type);
      if (!contract.ok) {
        rejected.push({ id: asset.id, reasons: contract.reasons });
        skipped += 1;
        continue;
      }
    }

    const patternMeta = patternMetadataFromContent(asset.body);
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
