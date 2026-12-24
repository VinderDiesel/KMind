import { KMindConfigSchema, type KMindConfig } from '@kmind/shared';
import type { Vault } from '../storage/vault.js';
import { NgramHashEmbedder } from './ngram-embedder.js';
import { OllamaEmbedder, OpenAiCompatibleEmbedder } from './http-embedders.js';
import { TransformersEmbedder } from './transformers-embedder.js';
import type { Embedder } from './types.js';

export type EmbeddingConfig = KMindConfig['embedding'];
type EnvLike = Record<string, string | undefined>;

const DEFAULT_EMBEDDING: EmbeddingConfig = KMindConfigSchema.parse({
  version: '1',
  vaultPath: '.',
}).embedding;

/** Default offline embedder used when no config is available. */
export function defaultEmbedder(): Embedder {
  return new NgramHashEmbedder(DEFAULT_EMBEDDING.dimension);
}

/**
 * Build the embedder described by `config.embedding`. Returns null when the
 * vector channel is disabled. API keys come from env only.
 */
export function createEmbedder(
  config: Partial<EmbeddingConfig> | undefined,
  env: EnvLike = process.env,
  fetchImpl?: typeof fetch,
): Embedder | null {
  const cfg = { ...DEFAULT_EMBEDDING, ...(config ?? {}) };
  if (!cfg.enabled) return null;
  const http = {
    model: cfg.model,
    baseUrl: cfg.baseUrl,
    dimension: cfg.dimension,
    timeoutMs: cfg.timeoutMs,
    batchSize: cfg.batchSize,
    minSimilarity: cfg.minSimilarity,
    queryPrefix: cfg.queryPrefix,
    documentPrefix: cfg.documentPrefix,
    ...(fetchImpl ? { fetchImpl } : {}),
  };
  switch (cfg.provider) {
    case 'ollama':
      return new OllamaEmbedder(http);
    case 'openai-compatible': {
      const apiKey = env[cfg.apiKeyEnv] ?? env.KMIND_EMBEDDING_API_KEY ?? env.OPENAI_API_KEY;
      return new OpenAiCompatibleEmbedder({ ...http, ...(apiKey ? { apiKey } : {}) });
    }
    case 'transformers':
      return new TransformersEmbedder(cfg.model, cfg.dimension, cfg.minSimilarity);
    case 'hash':
    default:
      return new NgramHashEmbedder(cfg.dimension, cfg.minSimilarity);
  }
}

/** Resolve the vault's configured embedder (offline default on config errors). */
export async function resolveVaultEmbedder(vault: Vault): Promise<Embedder | null> {
  try {
    const config = await vault.getConfig();
    return createEmbedder(config.embedding);
  } catch {
    return defaultEmbedder();
  }
}
