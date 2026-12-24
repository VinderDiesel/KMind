import type { ContextPack } from '@kmind/shared';
import type {
  SearchQueryLogAssembly,
  SearchQueryLogHit,
} from '../observability/search-query-log.js';
import type { SearchResult } from './types.js';

/**
 * Project hybrid search hits into query-log rows.
 */
export function hitsFromSearchResults(
  results: SearchResult[],
): SearchQueryLogHit[] {
  return results.map((r) => ({
    id: r.asset.id,
    score: r.score,
    matchedBy: r.matchedBy,
    title: r.asset.title,
    ...(r.vault ? { vault: r.vault } : {}),
    role: 'result' as const,
  }));
}

/**
 * Project pack hits into query-log rows with assembly roles.
 */
export function hitsFromPack(pack: ContextPack): SearchQueryLogHit[] {
  const hits: SearchQueryLogHit[] = [];
  const seen = new Set<string>();
  const push = (hit: SearchQueryLogHit) => {
    if (seen.has(hit.id)) return;
    seen.add(hit.id);
    hits.push(hit);
  };
  if (pack.focus) {
    push({
      id: pack.focus.id,
      score: 1,
      title: pack.focus.title,
      matchedBy: pack.trace?.focusMatchedBy,
      vault: pack.focus.vault,
      role: 'focus',
    });
  }
  for (const alt of pack.alternatives) {
    push({
      id: alt.id,
      score: alt.score,
      title: alt.title,
      matchedBy: alt.matchedBy,
      vault: alt.vault,
      role: 'alternative',
    });
  }
  for (const rel of pack.related) {
    push({
      id: rel.id,
      score: 0,
      title: rel.title,
      vault: rel.vault,
      role: 'related',
    });
  }
  for (const facet of pack.facets ?? []) {
    for (const item of facet.items) {
      push({
        id: item.id,
        score: item.score,
        title: item.title,
        matchedBy: item.matchedBy,
        vault: item.vault,
        role: 'facet',
      });
    }
  }
  return hits;
}

/**
 * Summarize how a pack organized retrieve hits into the returned payload.
 */
export function assemblyFromPack(pack: ContextPack): SearchQueryLogAssembly {
  const mode = pack.trace?.mode ?? (pack.focus ? (pack.query ? 'query' : 'id') : 'empty');
  return {
    mode,
    ...(pack.detail ? { detail: pack.detail } : {}),
    ...(pack.intent ? { intent: pack.intent } : {}),
    focusId: pack.focus?.id ?? null,
    ...(pack.trace?.focusMatchedBy?.length
      ? { focusMatchedBy: pack.trace.focusMatchedBy }
      : {}),
    alternativeIds: pack.alternatives.map((a) => a.id),
    relatedIds: pack.related.map((r) => r.id),
    facetTypes: (pack.facets ?? []).map((f) => f.type),
    neighborhoodCount: pack.neighborhood?.nodes.length ?? 0,
    hints: pack.hints.slice(0, 20),
    ...(pack.nextQueries?.length ? { nextQueries: pack.nextQueries } : {}),
    ...(pack.budget
      ? {
          budget: {
            maxChars: pack.budget.maxChars,
            usedChars: pack.budget.usedChars,
            truncated: pack.budget.truncated,
            truncatedSections: pack.budget.truncatedSections,
            stopReason: pack.budget.stopReason,
          },
        }
      : {}),
  };
}
