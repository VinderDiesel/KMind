import {
  PERSONAL_EXPERIENCE_PROJECT,
  type KnowledgeAsset,
} from '@kmind/shared';
import type { Vault } from '../storage/vault.js';
import type { SqliteStore } from '../storage/sqlite-store.js';
import { MarkdownStore } from '../storage/markdown-store.js';
import { pushPersonalGitSync } from './sync.js';

export interface ConfirmDraftsResult {
  published: string[];
  skipped: number;
  pushed: boolean;
  pushMessage?: string;
}

/**
 * Publish personal experience draft cards (status draft → reviewed),
 * then optionally push the personal experience git remote.
 * Drafts are the mine/auto-generated cards awaiting daily confirmation.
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
    const next: KnowledgeAsset = {
      ...asset,
      status: 'reviewed',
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

  return { published, skipped, pushed, pushMessage };
}
