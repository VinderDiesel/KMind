import { describe, expect, it } from 'vitest';
import { type KnowledgeAsset } from '@kmind/shared';
import { checkSummaryDensity, SUMMARY_MAX_CHARS } from './summary-density.js';

function asset(body: string, over: Partial<KnowledgeAsset> = {}): KnowledgeAsset {
  return {
    id: 'k-2026-01-01-001-abcd',
    type: 'pitfall',
    title: 't',
    body,
    project: 'kmind',
    status: 'active',
    ...over,
  } as KnowledgeAsset;
}

describe('checkSummaryDensity', () => {
  it('given lead with conclusion when check then no issue', () => {
    const issues = checkSummaryDensity([
      asset('# T\n\n结论：X 场景必须用 Y。\n\n## 适用场景\n- a\n'),
    ]);
    expect(issues).toHaveLength(0);
  });

  it('given body starting with heading when check then missing-lead issue', () => {
    const issues = checkSummaryDensity([asset('# T\n\n## 适用场景\n- a\n')]);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.rule).toBe('summary_density');
    expect(issues[0]!.message).toContain('前置摘要');
  });

  it('given overlong lead when check then length issue with count', () => {
    const long = '字'.repeat(SUMMARY_MAX_CHARS + 10);
    const issues = checkSummaryDensity([asset(`# T\n\n${long}\n\n## 细节\n`)]);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toContain(String(SUMMARY_MAX_CHARS + 10));
  });

  it('given deprecated asset when check then skipped', () => {
    const issues = checkSummaryDensity([
      asset('# T\n\n## a\n', { status: 'deprecated' }),
    ]);
    expect(issues).toHaveLength(0);
  });
});
