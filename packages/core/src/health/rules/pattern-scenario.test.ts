import { describe, expect, it } from 'vitest';
import { KnowledgeAssetSchema, PERSONAL_EXPERIENCE_PROJECT } from '@kmind/shared';
import { checkMissingPatternScenario } from './pattern-scenario.js';

function asset(overrides: Record<string, unknown>) {
  return KnowledgeAssetSchema.parse({
    id: 'k-2026-10-20-001-abcd',
    type: 'pitfall',
    title: 'demo',
    body: '## 现象\n- 报错\n',
    project: 'demo-app',
    status: 'published',
    confidence: 0.9,
    source: {
      terminal: 'manual',
      rawPath: 'manual/demo.jsonl',
      capturedAt: '2026-10-20T00:00:00.000Z',
    },
    context: {
      problem: 'p',
      decision: 'd',
      rationale: 'r',
    },
    ontologyClass: 'Pitfall',
    timestamp: '2026-10-20T00:00:00.000Z',
    ...overrides,
  });
}

describe('checkMissingPatternScenario', () => {
  it('given project pitfall without boundary when checked then one medium issue', () => {
    const issues = checkMissingPatternScenario([
      asset({ type: 'pitfall', project: 'demo-app' }),
    ]);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.rule).toBe('pattern_scenario');
    expect(issues[0]?.severity).toBe('medium');
    expect(issues[0]?.assetId).toBe('k-2026-10-20-001-abcd');
  });

  it('given project concept with 适用边界 when checked then no issue', () => {
    const issues = checkMissingPatternScenario([
      asset({
        type: 'concept',
        project: 'demo-app',
        body: '## 定义\n...\n\n## 适用边界\n仅限拆单场景。\n',
      }),
    ]);
    expect(issues).toEqual([]);
  });

  it('given project architecture_design without boundary when checked then ignored', () => {
    const issues = checkMissingPatternScenario([
      asset({ type: 'architecture_design', project: 'demo-app' }),
    ]);
    expect(issues).toEqual([]);
  });

  it('given personal pattern missing both when checked then medium unchanged', () => {
    const issues = checkMissingPatternScenario([
      asset({
        type: 'pitfall',
        project: PERSONAL_EXPERIENCE_PROJECT,
        status: 'published',
        body: '## 现象\n- 报错\n',
      }),
    ]);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.severity).toBe('medium');
    expect(issues[0]?.message).toContain('可迁移模式缺场景契约');
  });

  it('given deprecated project pitfall when checked then skipped', () => {
    const issues = checkMissingPatternScenario([
      asset({ type: 'pitfall', project: 'demo-app', status: 'deprecated' }),
    ]);
    expect(issues).toEqual([]);
  });
});
