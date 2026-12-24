import {
  PERSONAL_EXPERIENCE_PROJECT,
  type KnowledgeAsset,
} from '@kmind/shared';
import {
  assessPatternContract,
  isPatternTransferableType,
} from '../../experience/pattern-contract.js';
import type { HealthIssue } from './expiry.js';

/**
 * Flag transferable cards missing 适用场景 / 适用边界.
 * Project transferable gaps are medium and can veto coverage.complete.
 * Personal drafts stay low until confirm. Concept cards keep a heading check.
 * Diagnosis only — does not auto-fill bodies.
 */
const PROJECT_BOUNDARY_TYPES: ReadonlySet<string> = new Set([
  'pitfall',
  'best_practice',
  'problem_solution',
  'concept',
]);
const BOUNDARY_HEADING = /^##\s*(适用场景|适用边界)/m;

export function checkMissingPatternScenario(
  assets: KnowledgeAsset[],
): HealthIssue[] {
  const issues: HealthIssue[] = [];
  for (const a of assets) {
    if (a.status === 'deprecated') continue;
    if (a.metadata && a.metadata.supersededBy) continue;
    if (a.project === PERSONAL_EXPERIENCE_PROJECT) {
      if (!isPatternTransferableType(a.type)) continue;
      // Drafts are expected incomplete until confirm-drafts; still warn as low.
      const contract = assessPatternContract(a.body, a.type);
      if (contract.ok) continue;
      issues.push({
        rule: 'pattern_scenario',
        severity: a.status === 'draft' ? 'low' : 'medium',
        assetId: a.id,
        message: `可迁移模式缺场景契约：${contract.reasons.join('；')}`,
      });
      continue;
    }
    if (isPatternTransferableType(a.type)) {
      const contract = assessPatternContract(a.body, a.type);
      if (contract.ok) continue;
      issues.push({
        rule: 'pattern_scenario',
        severity: 'medium',
        assetId: a.id,
        message: `项目可迁移卡缺场景契约：${contract.reasons.join('；')}`,
      });
      continue;
    }
    if (!PROJECT_BOUNDARY_TYPES.has(a.type)) continue;
    if (BOUNDARY_HEADING.test(a.body)) continue;
    issues.push({
      rule: 'pattern_scenario',
      severity: 'medium',
      assetId: a.id,
      message: `项目卡缺「## 适用场景 / 适用边界」：写清前提与不适用范围后再验收`,
    });
  }
  return issues;
}
