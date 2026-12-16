import type { AutoReviewPolicy } from '@kmind/shared';
import type { Vault } from '../storage/vault.js';
import type { SqliteStore } from '../storage/sqlite-store.js';
import {
  evaluateRecentRecall,
  readSearchQueryLogWindow,
} from './protocol-receipt.js';
import { buildRecallGateError } from './recall-gate-error.js';

export { buildRecallGateError } from './recall-gate-error.js';

/**
 * True when a wizard (or explicit save) defined an auto-review job.
 */
export function isAutoReviewPolicyDefined(policy: AutoReviewPolicy): boolean {
  return (
    policy.enabled === true &&
    Boolean(policy.definedAt?.trim()) &&
    policy.rubric.trim().length > 0
  );
}

/**
 * Block project capture when `recall.gate=block` and there was no recent pack/search.
 * Personal / global projects are exempt.
 */
export async function assertProjectRecallGate(
  vault: Vault,
  store: SqliteStore,
  project: string,
): Promise<void> {
  const config = await vault.getConfig();
  if (config.recall.gate !== 'block') return;
  const trimmed = project.trim();
  if (!trimmed || trimmed === 'personal' || trimmed === 'global') return;

  const now = new Date();
  const windowMs = config.recall.windowHours * 60 * 60 * 1000;
  const focusCache = new Map<string, string | undefined>();
  const entries = await readSearchQueryLogWindow(
    vault.auditDir,
    now,
    windowMs,
  );
  for (const entry of entries) {
    const focusId = entry.focusId?.trim();
    if (!focusId || focusCache.has(focusId)) continue;
    const asset = await store.getAsset(focusId);
    focusCache.set(focusId, asset?.project);
  }

  const recentRecall = await evaluateRecentRecall({
    auditDir: vault.auditDir,
    project: trimmed,
    windowMs,
    now,
    resolveFocusProject: (focusId) => focusCache.get(focusId),
  });
  if (recentRecall.status === 'miss') {
    throw buildRecallGateError(trimmed, recentRecall.windowHours);
  }
}