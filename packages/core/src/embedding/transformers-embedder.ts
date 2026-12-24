import { KMindError } from '@kmind/shared';
import { l2normalize, type Embedder } from './types.js';

type FeatureExtractor = (
  texts: string[],
  opts: { pooling: 'mean'; normalize: boolean },
) => Promise<{ data: Float32Array | number[]; dims: number[] }>;

const OPTIONAL_MODULE = '@huggingface/transformers';

/**
 * Local ONNX embedder via the optional `@huggingface/transformers` package.
 * Not a core dependency: install it next to the CLI to enable
 * `embedding.provider: transformers`.
 */
export class TransformersEmbedder implements Embedder {
  readonly id: string;
  readonly local = false;
  readonly minSimilarity: number;
  private extractor: Promise<FeatureExtractor> | null = null;

  constructor(
    private readonly model: string,
    readonly dimension: number,
    minSimilarity?: number,
    private readonly loader: () => Promise<unknown> = () =>
      import(/* @vite-ignore */ OPTIONAL_MODULE as string),
  ) {
    this.id = `transformers:${model}:${dimension}`;
    this.minSimilarity = minSimilarity ?? 0.2;
  }

  private async getExtractor(): Promise<FeatureExtractor> {
    if (!this.extractor) {
      this.extractor = (async () => {
        let mod: { pipeline?: (task: string, model: string) => Promise<FeatureExtractor> };
        try {
          mod = (await this.loader()) as typeof mod;
        } catch (cause) {
          throw new KMindError('未安装可选依赖 @huggingface/transformers', {
            category: 'CONFIG_ERROR',
            severity: 'medium',
            retryable: false,
            suggestion:
              'pnpm add -g @huggingface/transformers，或把 embedding.provider 改为 ollama / hash',
            cause,
          });
        }
        if (typeof mod.pipeline !== 'function') {
          throw new KMindError('@huggingface/transformers 缺少 pipeline 导出', {
            category: 'CONFIG_ERROR',
            severity: 'medium',
            retryable: false,
            suggestion: '升级 @huggingface/transformers 到 v3+',
          });
        }
        return mod.pipeline('feature-extraction', this.model);
      })();
    }
    return this.extractor;
  }

  async embed(text: string): Promise<Float32Array> {
    const [v] = await this.embedBatch([text]);
    return v!;
  }

  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    if (texts.length === 0) return [];
    const extractor = await this.getExtractor();
    const out = await extractor(texts, { pooling: 'mean', normalize: true });
    const dim = out.dims[out.dims.length - 1] ?? this.dimension;
    if (dim !== this.dimension) {
      throw new KMindError(`Embedding 维度不符：期望 ${this.dimension}，实际 ${dim}`, {
        category: 'CONFIG_ERROR',
        severity: 'medium',
        retryable: false,
        suggestion: `把 config.embedding.dimension 改为 ${dim} 后 kmind reindex`,
      });
    }
    const data = Float32Array.from(out.data);
    const vectors: Float32Array[] = [];
    for (let i = 0; i < texts.length; i++) {
      vectors.push(l2normalize(data.slice(i * dim, (i + 1) * dim)));
    }
    return vectors;
  }
}
