import { segmentText } from '../text/segment.js';
import { l2normalize, type Embedder } from './types.js';

function fnv1a(s: string, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * Signed feature-hashing embedding over words, CJK bigrams and identifier
 * sub-words (log-TF). Offline and deterministic; unrelated texts land near 0
 * cosine instead of the all-positive bag-of-chars `hashEmbed`.
 */
export function ngramHashEmbed(text: string, dimension: number): Float32Array {
  const vec = new Float32Array(dimension);
  const counts = new Map<string, number>();
  for (const t of segmentText(text, { unigrams: false })) {
    counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  for (const [token, tf] of counts) {
    const h = fnv1a(token);
    const idx = h % dimension;
    const sign = (fnv1a(token, 0x9747b28c) & 1) === 0 ? 1 : -1;
    vec[idx] = (vec[idx] ?? 0) + sign * (1 + Math.log(tf));
  }
  return l2normalize(vec);
}

/** Default offline embedder (`provider: hash`). */
export class NgramHashEmbedder implements Embedder {
  readonly id: string;
  readonly local = true;

  constructor(
    readonly dimension = 384,
    readonly minSimilarity = 0.2,
  ) {
    this.id = `hash-ngram-v2:${dimension}`;
  }

  async embed(text: string): Promise<Float32Array> {
    return ngramHashEmbed(text, this.dimension);
  }

  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    return texts.map((t) => ngramHashEmbed(t, this.dimension));
  }
}
