import {
  loadRecentRecallFeedback,
} from '../observability/recall-feedback.js';
import type { Vault } from '../storage/vault.js';
import {
  createExperienceCandidate,
  listExperienceCandidates,
} from './candidates.js';
import type { ExperienceCandidate } from '@kmind/shared';

/** Weekly threshold of `missing_content` feedback per project (P2-8). */
export const RECALL_GAP_THRESHOLD = 3;

export interface RecallGapResult {
  created: ExperienceCandidate | null;
  missingCount: number;
  skippedReason?: 'below_threshold' | 'already_staged';
}

/**
 * Flywheel link (P2-8): when a project accumulates >= 3 `missing_content`
 * recall feedbacks in 7 days, stage ONE personal-experience candidate draft
 * per ISO week summarizing the missed queries. Drafts stay `open` — they
 * never auto-promote into knowledge/.
 */
export async function maybeStageMissingContentCandidate(
  vault: Vault,
  project: string,
  options: { now?: Date } = {},
): Promise<RecallGapResult> {
  const now = options.now ?? new Date();
  const entries = await loadRecentRecallFeedback(vault.auditDir, {
    windowHours: 168,
    now,
  });
  const misses = entries.filter(
    (e) => e.cause === 'missing_content' && (e.project ?? '') === project,
  );
  if (misses.length < RECALL_GAP_THRESHOLD) {
    return { created: null, missingCount: misses.length, skippedReason: 'below_threshold' };
  }

  const week = isoWeekKey(now);
  const sourceRef = `recall-gap:${project}:${week}`;
  const existing = await listExperienceCandidates(vault);
  if (existing.some((c) => c.sourceRef === sourceRef)) {
    return { created: null, missingCount: misses.length, skippedReason: 'already_staged' };
  }

  const queryCounts = new Map<string, number>();
  for (const e of misses) {
    const q = e.query?.trim();
    if (q) queryCounts.set(q, (queryCounts.get(q) ?? 0) + 1);
  }
  const top = [...queryCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);
  const topQuery = top[0]?.[0] ?? project;

  const content = [
    `# 漏召回缺口：${project}（${week}）`,
    '',
    `近 7 天 ${misses.length} 次 missing_content 反馈，高频未命中查询：`,
    '',
    ...top.map(([q, n]) => `- "${q}" ×${n}`),
    '',
    '## 适用场景',
    '',
    '（待补：什么任务信号下应召回这套经验）',
    '',
    '## 适用边界',
    '',
    '（待补：何时不适用；确认前不得晋升知识）',
  ].join('\n');

  const created = await createExperienceCandidate(vault, {
    title: `漏召回缺口：${project} — ${topQuery}`.slice(0, 200),
    content,
    type: 'problem',
    language: 'zh',
    confidence: 0.5,
    sourceKind: 'agent',
    sourceRef,
    notes: 'P2-8 飞轮：missing_content 周阈值自动生成，人审后才可晋升',
  });
  return { created, missingCount: misses.length };
}

/** ISO-week key like `2026-W50` (UTC-based, stable enough for dedup). */
function isoWeekKey(d: Date): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = (t.getUTCDay() + 6) % 7;
  t.setUTCDate(t.getUTCDate() - dayNum + 3);
  const firstThursday = new Date(Date.UTC(t.getUTCFullYear(), 0, 4));
  const firstDayNum = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(
    firstThursday.getUTCDate() - firstDayNum + 3,
  );
  const week =
    1 +
    Math.round(
      (t.getTime() - firstThursday.getTime()) / (7 * 24 * 3600 * 1000),
    );
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}
