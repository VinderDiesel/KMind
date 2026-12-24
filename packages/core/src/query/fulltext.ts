import type { SqliteStore } from '../storage/sqlite-store.js';
import { omitPendingMineDrafts } from '../experience/auto-review.js';
import { contentTokens } from '../text/segment.js';
import { rrfFuse } from './hybrid.js';
import type { SearchQuery, SearchResult } from './types.js';

const IDENTIFIER = /[a-z0-9]/;

/**
 * Latin identifiers / command names in a query (`coverage`, `diff-tree`,
 * `buildContextPack`). A card naming one is almost always relevant, yet in an
 * OR match the identifier's bm25 share is swamped by common CJK words.
 */
export function queryIdentifiers(query: string): string[] {
  return contentTokens(query).filter((t) => IDENTIFIER.test(t) && t.length >= 3);
}

/**
 * FTS5 fulltext search over CJK-segmented columns, ranked by weighted bm25
 * (title > scenario > tags > body).
 */
export async function fulltextSearch(
  store: SqliteStore,
  q: SearchQuery & { extraTerms?: string[] },
): Promise<SearchResult[]> {
  const base = {
    type: q.type,
    project: q.project,
    status: q.status,
    tags: q.tags,
    limit: q.limit ?? 10,
    minConfidence: q.minConfidence,
  };
  const toResults = (ranked: Array<{ asset: SearchResult['asset']; score: number }>): SearchResult[] =>
    ranked.map(({ asset, score }) => ({
      asset,
      score,
      matchedBy: ['fulltext'],
      highlights: [asset.title],
    }));
  const ids = [
    ...new Set([
      ...queryIdentifiers(q.query ?? ''),
      ...(q.extraTerms ?? []).flatMap((t) => queryIdentifiers(t)),
    ]),
  ];
  const [ranked, idRanked] = await Promise.all([
    store.fulltextRanked({
      ...base,
      query: q.query,
      ...(q.extraTerms?.length ? { extraTerms: q.extraTerms } : {}),
    }),
    ids.length > 0
      ? store.fulltextRanked({ ...base, query: ids.join(' ') })
      : Promise.resolve([]),
  ]);
  const results =
    idRanked.length === 0
      ? toResults(ranked)
      : rrfFuse([
          { channel: 'fulltext', weight: 1, hits: toResults(ranked) },
          { channel: 'fulltext', weight: 1.2, hits: toResults(idRanked) },
        ])
          .slice(0, base.limit)
          .map((r) => ({ ...r, matchedBy: ['fulltext' as const] }));
  return omitPendingMineDrafts(results, q.status);
}
