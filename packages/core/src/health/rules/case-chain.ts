import type { KnowledgeAsset } from '@kmind/shared';
import { inventoryProjectContent } from '../../query/content-inventory.js';
import type { HealthIssue } from './expiry.js';

/**
 * Flag broken problem → solution → outcome chains within each project.
 * Diagnosis only — does not capture missing cards.
 */
export function checkCaseChain(assets: KnowledgeAsset[]): HealthIssue[] {
  const issues: HealthIssue[] = [];
  const projects = [
    ...new Set(assets.map((a) => a.project).filter((p): p is string => Boolean(p))),
  ];
  for (const project of projects) {
    const inventory = inventoryProjectContent(assets, { project });
    for (const gap of inventory.gaps) {
      if (gap.kind !== 'case_gap') continue;
      issues.push({
        rule: 'case_chain',
        severity: gap.severity,
        ...(gap.assetId ? { assetId: gap.assetId } : {}),
        message: gap.message,
      });
    }
  }
  return issues;
}
