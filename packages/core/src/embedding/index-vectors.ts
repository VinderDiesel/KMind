import type { KnowledgeAsset } from '@kmind/shared';
import type { SqliteStore, StoredVector } from '../storage/sqlite-store.js';
import {
  assetEmbeddingText,
  chunkEmbeddingText,
  contentHash,
} from '../text/sections.js';
import type { Embedder } from './types.js';

export interface VectorIndexResult {
  model: string;
  /** Vectors written fresh by the embedder (asset + chunk). */
  embedded: number;
  /** Vectors carried over because model + content hash matched. */
  reused: number;
  /** Texts the embedder failed on (left without a vector). */
  failed: number;
  error?: string;
}

interface PendingVector {
  id: string;
  assetId: string;
  chunk: boolean;
  text: string;
  hash: string;
}

/**
 * Write asset-level and section-level vectors for `assets`. Vectors in
 * `previous` with the same model + content hash are reused instead of being
 * re-embedded (reindex keeps semantic recall without paying the model again).
 * Embedder failures are counted, never thrown: lexical recall keeps working.
 */
export async function indexAssetVectors(
  store: SqliteStore,
  embedder: Embedder,
  assets: KnowledgeAsset[],
  opts: { previous?: Map<string, StoredVector>; chunkVectors?: boolean } = {},
): Promise<VectorIndexResult> {
  const result: VectorIndexResult = { model: embedder.id, embedded: 0, reused: 0, failed: 0 };
  const previous = opts.previous ?? new Map<string, StoredVector>();
  const pending: PendingVector[] = [];

  const chunks =
    opts.chunkVectors === false ? [] : await store.listChunks(assets.map((a) => a.id));
  const titleById = new Map(assets.map((a) => [a.id, a.title]));

  const consider = async (item: PendingVector): Promise<void> => {
    const prev = previous.get(item.id);
    if (prev && prev.model === embedder.id && prev.contentHash === item.hash) {
      if (item.chunk) {
        await store.upsertChunkVector(item.id, item.assetId, prev.embedding, {
          model: embedder.id,
          contentHash: item.hash,
        });
      } else {
        await store.upsertVector(item.id, prev.embedding, {
          model: embedder.id,
          contentHash: item.hash,
        });
      }
      result.reused += 1;
      return;
    }
    pending.push(item);
  };

  for (const asset of assets) {
    const text = assetEmbeddingText(asset);
    await consider({ id: asset.id, assetId: asset.id, chunk: false, text, hash: contentHash(text) });
  }
  for (const c of chunks) {
    const text = chunkEmbeddingText(titleById.get(c.assetId) ?? '', c);
    await consider({ id: c.id, assetId: c.assetId, chunk: true, text, hash: contentHash(text) });
  }

  const batchSize = embedder.local ? 256 : 32;
  for (let i = 0; i < pending.length; i += batchSize) {
    const batch = pending.slice(i, i + batchSize);
    let vectors: Float32Array[];
    try {
      vectors = await embedder.embedBatch(batch.map((b) => b.text));
    } catch (err) {
      result.failed += batch.length;
      result.error = err instanceof Error ? err.message : String(err);
      continue;
    }
    for (let j = 0; j < batch.length; j++) {
      const item = batch[j]!;
      const vec = vectors[j];
      if (!vec) {
        result.failed += 1;
        continue;
      }
      if (item.chunk) {
        await store.upsertChunkVector(item.id, item.assetId, vec, {
          model: embedder.id,
          contentHash: item.hash,
        });
      } else {
        await store.upsertVector(item.id, vec, { model: embedder.id, contentHash: item.hash });
      }
      result.embedded += 1;
    }
  }
  await store.pruneChunkVectors();
  return result;
}

/**
 * Embed assets that lack a vector of the embedder's model (lazy backfill for
 * local embedders on the query path, and after compile).
 */
export async function backfillMissingVectors(
  store: SqliteStore,
  embedder: Embedder,
): Promise<VectorIndexResult | null> {
  const coverage = await store.vectorCoverage(embedder.id);
  if (coverage.embedded >= coverage.assets) return null;
  const assets = await store.queryAssets({ limit: 1_000_000 });
  const previous = await store.snapshotVectors();
  return indexAssetVectors(store, embedder, assets, { previous });
}
