import { type KnowledgeAsset } from '@kmind/shared';
import type { HealthIssue } from './expiry.js';

/**
 * Summary density gate for `detail=brief` one-hop usability (P1-5):
 * the pack brief `summary` is derived from the body's lead section (before the
 * first `##`). If it is missing the brief carries no conclusion; if it is too
 * long it stops being a scannable summary and inflates every recall.
 * Diagnosis only (low severity) — never vetoes coverage.complete.
 */
export const SUMMARY_MAX_CHARS = 300;

export function checkSummaryDensity(assets: KnowledgeAsset[]): HealthIssue[] {
  const issues: HealthIssue[] = [];
  for (const a of assets) {
    if (a.status === 'deprecated') continue;
    if (a.metadata && a.metadata.supersededBy) continue;
    const lead = extractLead(a.body);
    if (lead.length === 0) {
      issues.push({
        rule: 'summary_density',
        severity: 'low',
        assetId: a.id,
        message: `正文缺少前置摘要段（首个 ## 之前无结论句）— detail=brief 召回将无可用摘要`,
      });
      continue;
    }
    if (lead.length > SUMMARY_MAX_CHARS) {
      issues.push({
        rule: 'summary_density',
        severity: 'low',
        assetId: a.id,
        message: `前置摘要 ${lead.length} 字符（>${SUMMARY_MAX_CHARS}）— 精简为一句话结论，细节移到小节`,
      });
    }
  }
  return issues;
}

/** Body text before the first `##` heading, excluding the `# title` line. */
function extractLead(body: string): string {
  const lines = body.split('\n');
  const lead: string[] = [];
  for (const line of lines) {
    if (/^##\s/.test(line)) break;
    if (/^#\s/.test(line)) continue;
    lead.push(line);
  }
  return lead.join('\n').trim();
}
