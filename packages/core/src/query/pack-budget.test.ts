import { describe, expect, it } from 'vitest';
import type { ContextPack } from '@kmind/shared';
import {
  DEFAULT_PACK_MAX_CHARS,
  enforcePackBudget,
  packSerializedChars,
} from './pack-budget.js';

function makeBrief(id: string, bodyLen: number) {
  return {
    id,
    title: `Card ${id}`,
    type: 'best_practice' as const,
    project: 'kmind',
    bodyExcerpt: 'x'.repeat(bodyLen),
    summary: `summary ${id}`,
    tags: [] as string[],
    links: [] as { id: string; relation: string }[],
    related: [] as string[],
  };
}

function makePack(overrides: Partial<ContextPack> = {}): ContextPack {
  return {
    version: '1',
    detail: 'standard',
    focus: makeBrief('k-2026-10-01-001', 2000),
    alternatives: Array.from({ length: 5 }, (_, i) => ({
      id: `k-2026-10-01-1${i}`,
      title: `Alt ${i}`,
      type: 'pitfall' as const,
      score: 1 - i * 0.1,
      matchedBy: ['fulltext'],
    })),
    neighborhood: {
      depth: 1,
      truncated: false,
      nodes: Array.from({ length: 10 }, (_, i) => ({
        id: `k-2026-10-01-2${i}`,
        title: `Neighbor ${i}`,
        type: 'best_practice' as const,
        hop: i % 2 === 0 ? 1 : 2,
        project: 'kmind',
        hasCodeAnchors: false,
      })),
      links: Array.from({ length: 10 }, (_, i) => ({
        source: 'k-2026-10-01-001',
        target: `k-2026-10-01-2${i}`,
        relationType: 'related_to',
      })),
    },
    codeAnchors: [],
    anchorImpact: [
      {
        file: 'packages/core/src/query/context-pack.ts',
        symbol: 'buildContextPack',
        codegraphAvailable: true,
        callers: Array.from({ length: 6 }, (_, i) => ({
          name: `caller${i}`,
          filePath: `packages/core/src/query/caller${i}.ts`,
        })),
        coCiting: Array.from({ length: 6 }, (_, i) => ({
          id: `k-2026-10-01-3${i}`,
          title: `Co ${i}`,
          type: 'architecture_design' as const,
        })),
      },
    ],
    problemStatus: null,
    related: Array.from({ length: 8 }, (_, i) =>
      makeBrief(`k-2026-10-01-4${i}`, 400),
    ),
    hints: [],
    ...overrides,
  };
}

describe('enforcePackBudget', () => {
  it('given pack within budget when enforce then marks within_budget without changes', () => {
    const pack = enforcePackBudget(makePack({ related: [], neighborhood: null, anchorImpact: [] }), {
      detail: 'standard',
    });
    expect(pack.budget?.truncated).toBe(false);
    expect(pack.budget?.stopReason).toBe('within_budget');
    expect(pack.budget?.maxChars).toBe(DEFAULT_PACK_MAX_CHARS.standard);
    expect(pack.budget?.usedChars).toBe(packSerializedChars(pack));
    expect(pack.focus?.bodyExcerpt).toHaveLength(2000);
    expect(pack.hints).toEqual([]);
  });

  it('given pack trace when measuring then excludes telemetry from usedChars', () => {
    const base = makePack({ related: [], neighborhood: null, anchorImpact: [] });
    const withTrace = {
      ...base,
      trace: {
        mode: 'query' as const,
        focusMatchedBy: ['fulltext', 'semantic'],
        channels: { fulltext: 8, semantic: 4 },
      },
    };
    expect(packSerializedChars(withTrace)).toBe(packSerializedChars(base));
    const pack = enforcePackBudget(withTrace, { detail: 'standard' });
    expect(pack.trace?.channels?.fulltext).toBe(8);
    expect(pack.budget?.usedChars).toBe(packSerializedChars(base));
  });

  it('given tight budget when enforce then trims by fixed priority and stops under budget', () => {
    const base = makePack();
    const fullChars = packSerializedChars(base);
    const maxChars = 2500;
    expect(fullChars).toBeGreaterThan(maxChars);

    const pack = enforcePackBudget(base, { maxChars });
    expect(pack.budget?.maxChars).toBe(2500);
    expect(pack.budget?.truncated).toBe(true);
    expect(pack.budget?.stopReason).toBe('budget_exhausted');
    expect(pack.budget?.usedChars).toBeLessThanOrEqual(maxChars);
    expect(pack.budget?.usedChars).toBe(packSerializedChars(pack));
    // Priority: cheapest/highest-priority first
    expect(pack.budget?.truncatedSections[0]).toBe('anchorImpact');
    expect(pack.hints).toContain('budget_truncated:anchorImpact');
    expect(pack.hints).toContain('budget_stop:budget_exhausted');
    // Focus must survive
    expect(pack.focus?.id).toBe('k-2026-10-01-001');
    // Expandable follow-up commands present
    expect(pack.nextQueries?.some((q) => q.includes('--max-chars'))).toBe(true);
    expect(pack.nextQueries?.some((q) => q.includes('--detail full'))).toBe(true);
  });

  it('given very small budget when enforce then keeps focus minimal with focus_over_budget', () => {
    const pack = enforcePackBudget(makePack(), { maxChars: 200 });
    expect(pack.focus?.id).toBe('k-2026-10-01-001');
    expect(pack.focus?.bodyExcerpt).toBe('');
    expect(pack.budget?.maxChars).toBe(200);
    expect(pack.budget?.stopReason).toBe('focus_over_budget');
    expect(pack.budget?.truncated).toBe(true);
    expect(pack.budget?.truncatedSections).toContain('focus');
    expect(pack.hints).toContain('budget_truncated:focus');
    expect(pack.hints).toContain('budget_stop:focus_over_budget');
    // Lower priority sections all gone
    expect(pack.anchorImpact).toEqual([]);
    expect(pack.neighborhood).toBeNull();
    expect(pack.related).toEqual([]);
    expect(pack.alternatives).toEqual([]);
  });

  it('given invalid maxChars when enforce then falls back to detail default', () => {
    for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const pack = enforcePackBudget(makePack({ related: [] }), {
        maxChars: bad,
        detail: 'brief',
      });
      expect(pack.budget?.maxChars).toBe(DEFAULT_PACK_MAX_CHARS.brief);
    }
  });

  it('given already truncated pack when enforce again then does not restore dropped sections', () => {
    const first = enforcePackBudget(makePack(), { maxChars: 2500 });
    expect(first.alternatives.length < 5 || first.related.length < 8 || first.neighborhood === null).toBe(true);
    const second = enforcePackBudget(first, { maxChars: 2500 });
    expect(second.alternatives.length).toBe(first.alternatives.length);
    expect(second.related.length).toBe(first.related.length);
    expect(second.neighborhood?.nodes.length ?? 0).toBe(
      first.neighborhood?.nodes.length ?? 0,
    );
    expect(second.budget?.usedChars).toBe(packSerializedChars(second));
    expect(
      second.hints.filter((h: string) => h === 'budget_truncated:anchorImpact')
        .length,
    ).toBe(1);
  });

  it('given problem focus when budget tight then problemStatus can be dropped last', () => {
    const pack = enforcePackBudget(
      makePack({
        related: [],
        neighborhood: null,
        anchorImpact: [],
        focus: {
          ...makeBrief('k-2026-10-01-009', 400),
          type: 'problem' as const,
        },
        problemStatus: {
          problemId: 'k-2026-10-01-009',
          title: 'Open issue',
          status: 'open',
          summary: 'no solution yet',
          solutions: [],
          outcomes: [],
        },
      }),
      { maxChars: 600 },
    );
    expect(pack.budget?.truncated).toBe(true);
  });

  it('given tight budget when enforce then nextActions survive trimming', () => {
    const pack = enforcePackBudget(
      makePack({
        focus: null,
        nextActions: [
          { kind: 'broaden', detail: '换更宽的场景词重试：kmind pack "并发 请求"' },
          { kind: 'capture_opportunity', detail: '本次结论值得 capture' },
        ],
      }),
      { maxChars: 300 },
    );
    expect(pack.focus).toBeNull();
    expect(pack.nextActions).toBeDefined();
    expect(pack.nextActions!.map((a) => a.kind)).toEqual([
      'broaden',
      'capture_opportunity',
    ]);
  });
});
