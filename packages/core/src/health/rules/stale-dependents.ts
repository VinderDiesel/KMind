import type { KnowledgeAsset } from '@kmind/shared';
import {
  DEPENDENT_RELATIONS,
  type DependencyRelationRow,
} from '../../lifecycle/dependents.js';
import type { HealthIssue } from './expiry.js';

/**
 * Flag cards that still point at a stale target (deprecated / expired /
 * superseded). Diagnosis only — never rewrites either side of the edge.
 */
export function checkStaleDependents(
  assets: KnowledgeAsset[],
  relations: DependencyRelationRow[],
  now: Date = new Date(),
): HealthIssue[] {
  const nowMs = now.getTime();
  const byId = new Map(assets.map((a) => [a.id, a] as const));
  const supersededTargets = new Set(
    relations
      .filter((r) => r.relationType === 'supersedes')
      .map((r) => r.toId),
  );

  const staleReason = (target: KnowledgeAsset): string | null => {
    if (target.status === 'deprecated') return 'deprecated';
    if (supersededTargets.has(target.id)) return 'superseded';
    if (target.metadata && target.metadata.supersededBy) return 'superseded';
    if (target.expiresAt) {
      const exp = Date.parse(target.expiresAt);
      if (Number.isFinite(exp) && exp < nowMs) return `expired@${target.expiresAt}`;
    }
    return null;
  };

  const issues: HealthIssue[] = [];
  const seen = new Set<string>();
  for (const r of relations) {
    if (r.fromId === r.toId) continue;
    if (!DEPENDENT_RELATIONS.has(r.relationType)) continue;
    const target = byId.get(r.toId);
    const source = byId.get(r.fromId);
    if (!target || !source) continue;
    if (source.status === 'deprecated') continue;
    const reason = staleReason(target);
    if (!reason) continue;
    const key = `${r.fromId}->${r.toId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    issues.push({
      rule: 'stale_dependents',
      severity: 'medium',
      assetId: source.id,
      message: `引用的 ${r.toId}（${target.title}）已陈旧：${reason}，需复核本卡结论`,
      nextAction: `kmind expiry refresh --id ${r.toId} | kmind expiry supersede --id ${r.toId} --by <新卡id>`,
    });
  }
  return issues;
}
