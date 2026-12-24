import { describe, expect, it } from 'vitest';
import type { ContextPack } from '@kmind/shared';
import { rankingMetrics } from './runner.js';

function pack(ids: string[]): ContextPack {
  const [focus, ...rest] = ids;
  return {
    focus: focus ? ({ id: focus, type: 'pitfall' } as ContextPack['focus']) : null,
    alternatives: rest.map((id) => ({ id, type: 'concept' })) as ContextPack['alternatives'],
    facets: [],
  } as unknown as ContextPack;
}

describe('rankingMetrics', () => {
  it('given the relevant card at rank 2 when scoring then MRR is one half and recall@5 is 1', () => {
    const m = rankingMetrics(pack(['k-a', 'k-b', 'k-c']), {
      expectedFocusIds: ['k-b'],
      relevantIds: [],
      expectedFacets: [],
    });
    expect(m.firstRelevantRank).toBe(2);
    expect(m.reciprocalRank).toBeCloseTo(0.5);
    expect(m.recallAt5).toBe(1);
    expect(m.ndcgAt5).toBeGreaterThan(0.6);
    expect(m.ranked).toBe(true);
  });

  it('given no relevant card in the ranking when scoring then every ranking metric is 0', () => {
    const m = rankingMetrics(pack(['k-a']), {
      expectedFocusIds: ['k-missing'],
      relevantIds: [],
      expectedFacets: [],
    });
    expect(m).toMatchObject({ firstRelevantRank: null, reciprocalRank: 0, recallAt5: 0, ndcgAt5: 0 });
  });

  it('given expected facets when the pack covers one of two then facet coverage is one half', () => {
    const m = rankingMetrics(pack(['k-a', 'k-b']), {
      expectedFocusIds: [],
      relevantIds: [],
      expectedFacets: ['pitfall', 'architecture_design'],
    });
    expect(m.ranked).toBe(false);
    expect(m.facetCoverage).toBe(0.5);
  });
});
