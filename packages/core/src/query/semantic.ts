import type { SqliteStore } from '../storage/sqlite-store.js';
import { omitPendingMineDrafts } from '../experience/auto-review.js';
import { defaultEmbedder } from '../embedding/resolve.js';
import { cosine, type Embedder } from '../embedding/types.js';
import type { SearchQuery, SearchResult } from './types.js';

export { cosine } from '../embedding/types.js';

const queryVectorCache = new Map<string, Float32Array>();
const QUERY_CACHE_MAX = 256;

async function embedQuery(embedder: Embedder, text: string): Promise<Float32Array> {
  const key = `${embedder.id}\u0000${text}`;
  const hit = queryVectorCache.get(key);
  if (hit) return hit;
  const vec = embedder.embedQuery
    ? await embedder.embedQuery(text)
    : await embedder.embed(text);
  if (queryVectorCache.size >= QUERY_CACHE_MAX) {
    const first = queryVectorCache.keys().next().value;
    if (first !== undefined) queryVectorCache.delete(first);
  }
  queryVectorCache.set(key, vec);
  return vec;
}

/**
 * Dense retrieval: metadata pre-filter, then cosine over asset + section
 * vectors of the embedder's model (an asset scores its best vector).
 * Brute force over an in-memory matrix cached per index version.
 */
export async function semanticSearch(
  store: SqliteStore,
  q: SearchQuery,
  embedder: Embedder = defaultEmbedder(),
): Promise<SearchResult[]> {
  if (!q.query?.trim()) return [];
  const queryVec = await embedQuery(embedder, q.query);
  const rows = await store.vectorIndex(embedder.id);
  const best = new Map<string, number>();
  for (const r of rows) {
    if (q.project && r.project !== q.project) continue;
    if (q.type && r.type !== q.type) continue;
    if (q.status && r.status !== q.status) continue;
    if (q.minConfidence !== undefined && r.confidence < q.minConfidence) continue;
    const s = cosine(queryVec, r.embedding);
    if (s < embedder.minSimilarity) continue;
    const prev = best.get(r.assetId);
    if (prev === undefined || s > prev) best.set(r.assetId, s);
  }
  const scored = [...best.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, q.limit ?? 10);
  const assets = await store.getAssets(scored.map(([id]) => id));
  const results: SearchResult[] = [];
  for (const [id, score] of scored) {
    const asset = assets.get(id);
    if (!asset) continue;
    results.push({ asset, score, matchedBy: ['semantic'] });
  }
  return omitPendingMineDrafts(results, q.status);
}
