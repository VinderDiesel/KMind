import type { SqliteStore } from '../storage/sqlite-store.js';
import { omitPendingMineDrafts } from '../experience/auto-review.js';
import type { SearchQuery, SearchResult } from './types.js';

/**
 * FTS5 fulltext search.
 */
export async function fulltextSearch(
  store: SqliteStore,
  q: SearchQuery,
): Promise<SearchResult[]> {
  const assets = await store.queryAssets({
    query: q.query,
    type: q.type,
    project: q.project,
    status: q.status,
    tags: q.tags,
    limit: q.limit ?? 10,
    minConfidence: q.minConfidence,
  });
  const results: SearchResult[] = assets.map((asset, i) => ({
    asset,
    score: 1 / (i + 1),
    matchedBy: ['fulltext'],
    highlights: [asset.title],
  }));
  return omitPendingMineDrafts(results, q.status);
}
