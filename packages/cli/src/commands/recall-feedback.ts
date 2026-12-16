import { appendRecallFeedback, maybeStageMissingContentCandidate } from '@kmind/core';
import { KMindError, RecallCauseEnum } from '@kmind/shared';
import type { AppContext } from '../context.js';
import { success } from '../exit.js';

/**
 * Append a local usefulness signal for pack/search (audit only).
 */
export async function cmdRecallFeedback(
  ctx: AppContext,
  options: {
    useful: boolean;
    focusId?: string;
    query?: string;
    note?: string;
    cause?: string;
    project?: string;
    applied?: boolean;
    changed?: string[];
    decision?: string;
  },
): Promise<void> {
  const causeRaw = options.cause?.trim() || undefined;
  let cause: ReturnType<typeof RecallCauseEnum.parse> | undefined;
  if (causeRaw) {
    const parsed = RecallCauseEnum.safeParse(causeRaw);
    if (!parsed.success) {
      throw new KMindError(`invalid --cause=${causeRaw}`, {
        category: 'CONFIG_ERROR',
        severity: 'low',
        retryable: true,
        suggestion: `cause must be one of: ${RecallCauseEnum.options.join(' | ')}`,
      });
    }
    cause = parsed.data;
  }
  const project = options.project?.trim() || undefined;
  const changedFiles = (options.changed ?? [])
    .map((s) => s.trim())
    .filter(Boolean);
  const path = await appendRecallFeedback(ctx.vault.auditDir, {
    useful: options.useful,
    focusId: options.focusId?.trim() || undefined,
    query: options.query?.trim() || undefined,
    note: options.note?.trim() || undefined,
    ...(cause ? { cause } : {}),
    ...(project ? { project } : {}),
    applied: options.applied,
    changedFiles: changedFiles.length > 0 ? changedFiles : undefined,
    changedDecision: options.decision?.trim() || undefined,
    source: 'cli',
  });
  // P2-8 flywheel: repeated missing_content stages a draft candidate.
  let recallGap: { created?: string; missingCount: number } | undefined;
  if (cause === 'missing_content' && project) {
    try {
      const gap = await maybeStageMissingContentCandidate(ctx.vault, project);
      recallGap = {
        missingCount: gap.missingCount,
        ...(gap.created ? { created: gap.created.id } : {}),
      };
    } catch {
      /* staging is best-effort */
    }
  }
  success(
    {
      ok: true,
      path,
      useful: options.useful,
      ...(cause ? { cause } : {}),
      ...(project ? { project } : {}),
      ...(options.applied !== undefined ? { applied: options.applied } : {}),
      ...(recallGap ? { recallGap } : {}),
    },
    ctx.json,
  );
}
