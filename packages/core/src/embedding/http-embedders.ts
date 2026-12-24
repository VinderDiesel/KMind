import { z } from 'zod';
import { KMindError } from '@kmind/shared';
import { l2normalize, type Embedder } from './types.js';

type FetchLike = typeof fetch;

export interface HttpEmbedderOptions {
  model: string;
  baseUrl: string;
  dimension: number;
  timeoutMs: number;
  batchSize: number;
  minSimilarity?: number;
  queryPrefix?: string;
  documentPrefix?: string;
  apiKey?: string;
  fetchImpl?: FetchLike;
}

const OllamaEmbedResponseSchema = z.object({
  embeddings: z.array(z.array(z.number())).min(1),
});

const OpenAiEmbedResponseSchema = z.object({
  data: z
    .array(
      z.object({
        index: z.number().int().nonnegative().optional(),
        embedding: z.array(z.number()),
      }),
    )
    .min(1),
});

function adapterError(message: string, suggestion: string, cause?: unknown): KMindError {
  return new KMindError(message, {
    category: 'ADAPTER_ERROR',
    severity: 'medium',
    retryable: true,
    suggestion,
    cause,
  });
}

async function postJson(
  fetchImpl: FetchLike,
  url: string,
  body: unknown,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (cause) {
    throw adapterError(
      `Embedding 请求失败：${cause instanceof Error ? cause.message : String(cause)}`,
      `检查 embedding.baseUrl=${url} 是否可达（本地 Ollama 需先 ollama pull 模型）`,
      cause,
    );
  }
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw adapterError(
      `Embedding 接口返回 HTTP ${response.status}`,
      `检查 embedding.model 与鉴权：${text.slice(0, 200)}`,
    );
  }
  try {
    return await response.json();
  } catch (cause) {
    throw adapterError('Embedding 接口返回非 JSON', '确认 baseUrl 指向 embedding 端点', cause);
  }
}

function toVectors(rows: number[][], dimension: number): Float32Array[] {
  return rows.map((row) => {
    if (row.length !== dimension) {
      throw adapterError(
        `Embedding 维度不符：期望 ${dimension}，实际 ${row.length}`,
        `把 config.embedding.dimension 改为 ${row.length} 后 kmind reindex`,
      );
    }
    return l2normalize(Float32Array.from(row));
  });
}

abstract class BatchingHttpEmbedder implements Embedder {
  abstract readonly id: string;
  readonly local = false;
  readonly dimension: number;
  readonly minSimilarity: number;
  protected readonly fetchImpl: FetchLike;

  constructor(protected readonly opts: HttpEmbedderOptions) {
    this.dimension = opts.dimension;
    this.minSimilarity = opts.minSimilarity ?? 0.2;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  protected abstract request(texts: string[]): Promise<Float32Array[]>;

  async embed(text: string): Promise<Float32Array> {
    const [vec] = await this.embedBatch([text]);
    return vec!;
  }

  async embedQuery(text: string): Promise<Float32Array> {
    const [vec] = await this.request([`${this.opts.queryPrefix ?? ''}${text}`]);
    return vec!;
  }

  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    const out: Float32Array[] = [];
    const size = Math.max(1, this.opts.batchSize);
    const prefix = this.opts.documentPrefix ?? '';
    for (let i = 0; i < texts.length; i += size) {
      const batch = texts.slice(i, i + size).map((t) => `${prefix}${t}`);
      out.push(...(await this.request(batch)));
    }
    return out;
  }
}

/** Ollama `/api/embed` (bge-m3, nomic-embed-text, qwen3-embedding …). */
export class OllamaEmbedder extends BatchingHttpEmbedder {
  readonly id: string;

  constructor(opts: HttpEmbedderOptions) {
    super(opts);
    this.id = `ollama:${opts.model}:${opts.dimension}`;
  }

  protected async request(texts: string[]): Promise<Float32Array[]> {
    const base = (this.opts.baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    const json = await postJson(
      this.fetchImpl,
      `${base}/api/embed`,
      { model: this.opts.model, input: texts },
      {},
      this.opts.timeoutMs,
    );
    const parsed = OllamaEmbedResponseSchema.safeParse(json);
    if (!parsed.success || parsed.data.embeddings.length !== texts.length) {
      throw adapterError('Ollama embed 响应格式异常', '确认 Ollama ≥0.3 且模型支持 embedding');
    }
    return toVectors(parsed.data.embeddings, this.dimension);
  }
}

/** OpenAI-format `/embeddings` (OpenAI / vLLM / TEI / Xinference / LiteLLM …). */
export class OpenAiCompatibleEmbedder extends BatchingHttpEmbedder {
  readonly id: string;

  constructor(opts: HttpEmbedderOptions) {
    super(opts);
    this.id = `openai-compatible:${opts.model}:${opts.dimension}`;
  }

  protected async request(texts: string[]): Promise<Float32Array[]> {
    if (!this.opts.baseUrl.trim()) {
      throw adapterError(
        'openai-compatible embedding 缺少 baseUrl',
        '在 config.yaml 设置 embedding.baseUrl（如 http://127.0.0.1:8080/v1）',
      );
    }
    const base = this.opts.baseUrl.replace(/\/+$/, '');
    const url = base.endsWith('/embeddings') ? base : `${base}/embeddings`;
    const headers: Record<string, string> = this.opts.apiKey
      ? { authorization: `Bearer ${this.opts.apiKey}` }
      : {};
    const json = await postJson(
      this.fetchImpl,
      url,
      { model: this.opts.model, input: texts },
      headers,
      this.opts.timeoutMs,
    );
    const parsed = OpenAiEmbedResponseSchema.safeParse(json);
    if (!parsed.success || parsed.data.data.length !== texts.length) {
      throw adapterError('embeddings 响应格式异常', '确认网关实现 OpenAI /embeddings 协议');
    }
    const ordered = [...parsed.data.data].sort(
      (a, b) => (a.index ?? 0) - (b.index ?? 0),
    );
    return toVectors(
      ordered.map((d) => d.embedding),
      this.dimension,
    );
  }
}
