import type { SearchResult } from './types.js';

export interface HybridWeights {
  fulltext: number;
  semantic: number;
  graph: number;
}

export type RetrievalChannel = SearchResult['matchedBy'][number];

/** One ranked list fed into reciprocal-rank fusion. */
export interface RankedList {
  channel: RetrievalChannel;
  weight: number;
  hits: SearchResult[];
}

/** RRF damping constant (Cormack et al.; same default as cross-vault fusion). */
export const RRF_K = 60;

/**
 * Weighted Reciprocal Rank Fusion: score = Σ w_c / (k + rank_c + 1),
 * normalized by the best achievable score so a hit ranked first by every
 * channel scores 1. Rank-based, so channels with different score scales
 * (bm25, cosine, PageRank) combine without calibration.
 */
export function rrfFuse(lists: RankedList[], k = RRF_K): SearchResult[] {
  const active = lists.filter((l) => l.hits.length > 0 && l.weight > 0);
  if (active.length === 0) return [];
  const best = active.reduce((sum, l) => sum + l.weight / (k + 1), 0);
  const map = new Map<string, SearchResult>();
  for (const list of active) {
    const seen = new Set<string>();
    let rank = 0;
    for (const r of list.hits) {
      if (seen.has(r.asset.id)) continue;
      seen.add(r.asset.id);
      const contribution = list.weight / (k + rank + 1) / best;
      rank += 1;
      const existing = map.get(r.asset.id);
      if (!existing) {
        map.set(r.asset.id, {
          ...r,
          score: contribution,
          matchedBy: [list.channel],
        });
      } else {
        existing.score += contribution;
        if (!existing.matchedBy.includes(list.channel)) {
          existing.matchedBy.push(list.channel);
        }
      }
    }
  }
  return [...map.values()].sort((a, b) => b.score - a.score);
}

/**
 * Fuse fulltext / semantic / graph lists with weighted RRF.
 */
export function hybridSearch(
  results: {
    fulltext: SearchResult[];
    semantic: SearchResult[];
    graph: SearchResult[];
  },
  weights: HybridWeights = { fulltext: 1.0, semantic: 0.7, graph: 0.5 },
): SearchResult[] {
  return rrfFuse([
    { channel: 'fulltext', weight: weights.fulltext, hits: results.fulltext },
    { channel: 'semantic', weight: weights.semantic, hits: results.semantic },
    { channel: 'graph', weight: weights.graph, hits: results.graph },
  ]);
}
