import type { KnowledgeAsset } from '@kmind/shared';
import type { SqliteStore } from '../storage/sqlite-store.js';
import {
  extractPatternSections,
  isActionableVerification,
  isPatternTransferableType,
} from '../experience/pattern-contract.js';
import {
  duplicateCaptureReason,
  solvesLinkReason,
} from '../query/content-inventory.js';
import type { CaptureQualityResult } from './capture-quality.js';

export { isActionableVerification };

/** Write-time value gate: quality reasons plus duplicate, solves, and verification. */
export interface WriteValueResult {
  ok: boolean;
  reasons: string[];
  hints: string[];
  /** 0–100. Higher means the card is more reusable and checkable. */
  score: number;
}

/**
 * Score whether a draft is worth writing.
 * Does not rewrite the body.
 */
export function scoreWriteValue(
  body: string,
  type: string,
  quality: CaptureQualityResult,
): number {
  let score = quality.ok ? 55 : 20;
  if (!isPatternTransferableType(type)) {
    return clamp(score + (quality.hints.length === 0 ? 15 : 0));
  }
  const sections = extractPatternSections(body);
  if ((sections.scenario?.trim().length ?? 0) >= 12) score += 15;
  if ((sections.boundary?.trim().length ?? 0) >= 8) score += 15;
  if (isActionableVerification(sections.verification)) score += 15;
  return clamp(score);
}

/**
 * Collect duplicate and solves failures against existing peers.
 * Missing solves targets are loaded by id when they are outside the peer page.
 */
export async function collectWriteConflicts(
  store: SqliteStore,
  peers: KnowledgeAsset[],
  input: {
    title: string;
    body: string;
    project: string;
    links?: Array<{ id: string; relation: string }>;
    ignoreId?: string;
  },
): Promise<string[]> {
  const reasons: string[] = [];
  const duplicate = duplicateCaptureReason(peers, {
    title: input.title,
    body: input.body,
    project: input.project,
    ...(input.ignoreId ? { ignoreId: input.ignoreId } : {}),
  });
  if (duplicate) reasons.push(duplicate);

  const links = input.links ?? [];
  const solved = new Map(peers.map((peer) => [peer.id, peer] as const));
  for (const link of links) {
    if (link.relation !== 'solves' || solved.has(link.id)) continue;
    const found = await store.getAsset(link.id);
    if (found) solved.set(found.id, found);
  }
  const solvesReason = solvesLinkReason(links, (id) => solved.get(id));
  if (solvesReason) reasons.push(solvesReason);
  return reasons;
}

/**
 * Merge capture quality with write conflicts and a value score.
 */
export function finalizeWriteValue(
  quality: CaptureQualityResult,
  conflicts: string[],
  body: string,
  type: string,
): WriteValueResult {
  const reasons = [...quality.reasons, ...conflicts];
  return {
    ok: reasons.length === 0,
    reasons,
    hints: quality.hints,
    score: scoreWriteValue(body, type, {
      ...quality,
      ok: reasons.length === 0,
    }),
  };
}

function clamp(n: number): number {
  return Math.max(0, Math.min(100, Math.round(n)));
}
