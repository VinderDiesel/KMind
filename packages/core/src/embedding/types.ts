/**
 * Text embedder. `id` identifies the vector space (provider + model + dim);
 * vectors produced under different ids are never compared.
 */
export interface Embedder {
  readonly id: string;
  readonly dimension: number;
  /** Cosine floor below which a semantic hit is treated as noise. */
  readonly minSimilarity: number;
  /** True for offline deterministic embedders (cheap; safe on query path). */
  readonly local: boolean;
  embed(text: string): Promise<Float32Array>;
  embedBatch(texts: string[]): Promise<Float32Array[]>;
  /** Query-side embedding (instruction-prefixed models differ from documents). */
  embedQuery?(text: string): Promise<Float32Array>;
}

/** L2-normalize in place and return the same vector. */
export function l2normalize(vec: Float32Array): Float32Array {
  let norm = 0;
  for (let i = 0; i < vec.length; i++) norm += (vec[i] ?? 0) ** 2;
  norm = Math.sqrt(norm);
  if (norm === 0) return vec;
  for (let i = 0; i < vec.length; i++) vec[i] = (vec[i] ?? 0) / norm;
  return vec;
}

/** Cosine similarity of two vectors (dimension mismatch compares the prefix). */
export function cosine(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    dot += av * bv;
    na += av * av;
    nb += bv * bv;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom === 0 ? 0 : dot / denom;
}
