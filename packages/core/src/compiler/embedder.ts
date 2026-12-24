import type { Embedder } from '../embedding/types.js';

export type { Embedder } from '../embedding/types.js';

/**
 * Legacy bag-of-chars embedder (`hash-v1`). Kept for the freshness judge's
 * pair features; the index default is `NgramHashEmbedder`.
 */
export class LocalEmbedder implements Embedder {
  readonly id: string;
  readonly minSimilarity = 0.5;
  readonly local = true;

  constructor(readonly dimension = 384) {
    this.id = `hash-v1:${dimension}`;
  }

  async embed(text: string): Promise<Float32Array> {
    return hashEmbed(text, this.dimension);
  }

  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    return Promise.all(texts.map((t) => this.embed(t)));
  }
}

/**
 * Simple bag-of-chars hashing to fixed-dim unit vector. Must stay aligned
 * with `@kmind/freshness-judge` `hashEmbed` (pair features).
 */
export function hashEmbed(text: string, dimension: number): Float32Array {
  const vec = new Float32Array(dimension);
  const normalized = text.toLowerCase();
  for (let i = 0; i < normalized.length; i++) {
    const code = normalized.charCodeAt(i);
    const idx = code % dimension;
    vec[idx] += 1;
    vec[(idx * 31 + code) % dimension] += 0.5;
  }
  let norm = 0;
  for (let i = 0; i < dimension; i++) norm += (vec[i] ?? 0) ** 2;
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < dimension; i++) {
    vec[i] = (vec[i] ?? 0) / norm;
  }
  return vec;
}
