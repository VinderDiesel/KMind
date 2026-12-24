import { KnowledgeAssetIdPattern, type KnowledgeAsset } from '@kmind/shared';
import path from 'node:path';
import { promises as fs, constants as fsConstants } from 'node:fs';
import { spawnSync } from 'node:child_process';
import type { FreshnessJudge } from '@kmind/freshness-judge';
import type { Vault } from '../storage/vault.js';
import { SqliteStore } from '../storage/sqlite-store.js';
import { appendSearchQueryLog } from '../observability/search-query-log.js';
import {
  assemblyFromPack,
  hitsFromPack,
  hitsFromSearchResults,
} from './query-log.js';
import { graphQuery } from './graph.js';
import { retrieve } from './retrieve.js';
import type {
  QueryEngine,
  SearchQuery,
  SearchResult,
  SearchTrace,
} from './types.js';
import type { Embedder } from '../embedding/types.js';
import { resolveVaultEmbedder } from '../embedding/resolve.js';
import { backfillMissingVectors } from '../embedding/index-vectors.js';
import {
  expandWithSynonyms,
  feedbackPrior,
  loadCardFeedback,
  loadRankerWeights,
  loadSynonyms,
} from './ranker.js';
import type { CardPrior, ChannelWeights } from './retrieve.js';
import { getProblemStatus } from './problem-status.js';
import { inferCodeRootFromVault } from './anchor-fs.js';
import { assessCoverageWithProtocol } from './coverage-with-protocol.js';
import { buildContextPack } from './context-pack.js';
import {
  isCurrentView,
  isVisibleAt,
  parseAsOf,
} from '../lifecycle/freshness.js';
import { loadFreshnessRuntime } from '../lifecycle/freshness-runtime.js';

export interface QueryEngineOptions {
  /** `null` skips artifact loading. Omit to load when weights exist. */
  judge?: FreshnessJudge | null;
  /** `null` disables dense recall. Omit to use `config.embedding`. */
  embedder?: Embedder | null;
}

/**
 * Resolves the vault embedder once and keeps vectors in step with the
 * index: local embedders backfill missing vectors on first query; remote
 * ones only report a `vectors_incomplete` hint (no surprise network cost).
 */
function createVectorGuard(
  vault: Vault,
  store: SqliteStore,
  injected: Embedder | null | undefined,
) {
  let embedderPromise: Promise<Embedder | null> | null = null;
  let checkedVersion: string | null = null;
  let lastHint: string | null = null;
  const embedder = (): Promise<Embedder | null> => {
    if (injected !== undefined) return Promise.resolve(injected);
    embedderPromise ??= resolveVaultEmbedder(vault);
    return embedderPromise;
  };
  return {
    embedder,
    async ensure(): Promise<{ embedder: Embedder | null; hints: string[] }> {
      const e = await embedder();
      if (!e) return { embedder: null, hints: [] };
      const version = store.dataVersion();
      if (checkedVersion === version) {
        return { embedder: e, hints: lastHint ? [lastHint] : [] };
      }
      lastHint = null;
      try {
        if (e.local) {
          await backfillMissingVectors(store, e);
        } else {
          const cov = await store.vectorCoverage(e.id);
          if (cov.embedded < cov.assets) {
            lastHint = `vectors_incomplete:${cov.embedded}/${cov.assets} — run kmind reindex to embed with ${e.id}`;
          }
        }
      } catch {
        lastHint = 'vectors_backfill_failed — semantic recall may be partial';
      }
      checkedVersion = store.dataVersion();
      return { embedder: e, hints: lastHint ? [lastHint] : [] };
    },
  };
}

/**
 * Create a hybrid query engine bound to a vault.
 */
/**
 * Channel self-probe for Agents (P0-2 three-level fallback):
 * which invocation path is usable from this vault right now.
 * - `cli`: kmind binary on PATH and the vault is writable
 * - `rawFiles`: vault `knowledge/` directory exists (last-resort direct read)
 */
export async function probeChannels(
  vaultRoot: string,
): Promise<{ mcp: boolean; cli: boolean; rawFiles: boolean }> {
  let cli = false;
  try {
    const which = spawnSync('which', ['kmind'], { timeout: 3000 });
    if (which.status === 0) {
      await fs.access(vaultRoot, fsConstants.W_OK);
      cli = true;
    }
  } catch {
    cli = false;
  }
  let rawFiles = false;
  try {
    const st = await fs.stat(path.join(vaultRoot, 'knowledge'));
    rawFiles = st.isDirectory();
  } catch {
    rawFiles = false;
  }
  return { mcp: true, cli, rawFiles };
}

export function createQueryEngine(
  vault: Vault,
  existingStore?: SqliteStore,
  options?: QueryEngineOptions,
): QueryEngine {
  const store = existingStore ?? new SqliteStore(vault.indexPath);
  const vectors = createVectorGuard(vault, store, options?.embedder);
  let learnedAt = 0;
  let learned: {
    weights: Partial<ChannelWeights> | null;
    synonyms: Record<string, string[]>;
    prior: CardPrior;
  } | null = null;
  const packCache = new Map<string, { version: string; pack: Awaited<ReturnType<typeof buildContextPack>> }>();
  const learnedRanking = async () => {
    if (learned && Date.now() - learnedAt < 15_000) return learned;
    const [weights, synonyms, feedback] = await Promise.all([
      loadRankerWeights(vault.root),
      loadSynonyms(vault.root),
      loadCardFeedback(vault.auditDir).catch(() => new Map()),
    ]);
    learned = { weights, synonyms, prior: feedbackPrior(feedback) };
    learnedAt = Date.now();
    return learned;
  };
  async function searchDetailed(q: SearchQuery): Promise<SearchTrace> {
    const started = Date.now();
    const limit = q.limit ?? 10;
    const trimmed = q.query?.trim() ?? '';
    let results: SearchResult[] = [];
    let channels: Record<string, number> | undefined;
    let retrieveHints: string[] | undefined;
    try {
      const runtime = await loadFreshnessRuntime(vault);
      const judge = q.judge !== undefined ? q.judge : (options?.judge !== undefined ? options.judge : runtime.judge);
      const now = new Date();
      const asOf = q.asOf ? parseAsOf(q.asOf) : undefined;
      if (KnowledgeAssetIdPattern.test(trimmed)) {
        const exact = await store.getAsset(trimmed);
        if (exact) {
          const superseded = await store.listSupersededIds([exact.id], asOf);
          const visible = asOf
            ? isVisibleAt(exact, asOf, superseded)
            : isCurrentView(exact, now, superseded);
          results = [
            {
              asset: exact,
              score: 1,
              matchedBy: ['id'],
              stale: !visible,
            },
          ];
          channels = { id: 1 };
          retrieveHints = ['id_lookup'];
          return { hits: results, channels, hints: retrieveHints };
        }
      }
      const { embedder } = await vectors.ensure();
      const ranking = await learnedRanking();
      const retrieved = await retrieve(store, {
        ...q,
        limit,
        embedder,
        filterStale: runtime.filterStale,
        judge,
        modelConfidence: runtime.modelConfidence,
        ...(ranking.weights ? { weights: ranking.weights } : {}),
        extraTerms: expandWithSynonyms(trimmed, ranking.synonyms),
        priors: [ranking.prior],
      });
      results = retrieved.hits;
      channels = retrieved.channels as Record<string, number>;
      retrieveHints = retrieved.hints;
      return {
        hits: results,
        ...(channels ? { channels } : {}),
        ...(retrieveHints?.length ? { hints: retrieveHints } : {}),
      };
    } finally {
      if (q.auditLog !== false) {
        const hits = hitsFromSearchResults(results);
        await appendSearchQueryLog(vault.auditDir, {
          kind: 'search',
          query: trimmed,
          project: q.project,
          type: q.type,
          limit,
          resultCount: results.length,
          topHits: hits.slice(0, 5),
          hits,
          empty: results.length === 0,
          latencyMs: Date.now() - started,
          source: q.source ?? 'engine',
          ...(channels ? { channels } : {}),
          ...(retrieveHints?.length ? { hints: retrieveHints } : {}),
        });
      }
    }
  }

  return {
    async search(q: SearchQuery): Promise<SearchResult[]> {
      return (await searchDetailed(q)).hits;
    },

    searchDetailed,

    async getById(id: string): Promise<KnowledgeAsset | null> {
      return store.getAsset(id);
    },

    async related(id: string, depth = 1): Promise<KnowledgeAsset[]> {
      const ids = await store.getRelated(id, Math.min(depth, 5));
      const byId = await store.getAssets(ids);
      return ids.map((rid) => byId.get(rid)).filter((a): a is KnowledgeAsset => Boolean(a));
    },

    async graphQuery(cypherLike: string): Promise<unknown[]> {
      return graphQuery(store, cypherLike);
    },

    async status(): Promise<Record<string, unknown>> {
      const embedder = await vectors.embedder();
      const coverage = embedder ? await store.vectorCoverage(embedder.id) : null;
      return {
        vaultPath: vault.root,
        assetCount: await store.countAssets(),
        lastCompileAt: await store.getLastCompileTime(),
        compileState: await store.getCompileState(),
        channels: await probeChannels(vault.root),
        vectors: embedder
          ? { model: embedder.id, local: embedder.local, ...coverage }
          : { model: null, disabled: true },
      };
    },

    async problemStatus(problemId: string): Promise<unknown> {
      return getProblemStatus(store, problemId);
    },

    async coverage(opts: {
      project: string;
      topic?: string;
      hubId?: string;
    }): Promise<unknown> {
      return assessCoverageWithProtocol(vault, store, opts);
    },

    async pack(opts) {
      const started = Date.now();
      const runtime = await loadFreshnessRuntime(vault);
      const judge = opts.judge !== undefined ? opts.judge : runtime.judge;
      let packOpts = {
        ...opts,
        judge,
        filterStale: opts.filterStale ?? runtime.filterStale,
        modelConfidence: opts.modelConfidence ?? runtime.modelConfidence,
        featureTreePath: path.join(vault.root, 'FEATURE_TREE.md'),
      };
      try {
        const config = await vault.getConfig();
        packOpts = {
          ...packOpts,
          codeRoot: opts.codeRoot ?? inferCodeRootFromVault(vault.root),
          codegraphEnabled: opts.codegraphEnabled ?? config.codegraph.enabled,
          codegraphCommand: opts.codegraphCommand ?? config.codegraph.command,
          codegraphTimeoutMs:
            opts.codegraphTimeoutMs ?? config.codegraph.timeoutMs,
          callersLimit: opts.callersLimit ?? config.codegraph.callersLimit,
          coCiteLimit: opts.coCiteLimit ?? config.codegraph.coCiteLimit,
        };
      } catch {
        packOpts = {
          ...packOpts,
          codeRoot: opts.codeRoot ?? inferCodeRootFromVault(vault.root),
        };
      }
      const { embedder, hints: vectorHints } = await vectors.ensure();
      const ranking = await learnedRanking();
      const cacheKey = JSON.stringify({
        id: opts.id,
        query: opts.query,
        project: opts.project,
        type: opts.type,
        detail: opts.detail,
        maxChars: opts.maxChars,
        files: opts.files,
        symbols: opts.symbols,
        excludeIds: opts.excludeIds,
        asOf: opts.asOf,
      });
      const version = store.dataVersion();
      const cached = packCache.get(cacheKey);
      const cacheHit = Boolean(cached && cached.version === version);
      const pack = cacheHit
        ? structuredClone(cached!.pack)
        : await buildContextPack(store, {
            ...packOpts,
            embedder: opts.embedder !== undefined ? opts.embedder : embedder,
            extraHints: [...(opts.extraHints ?? []), ...vectorHints],
            weights: opts.weights ?? ranking.weights ?? undefined,
            extraTerms: [
              ...(opts.extraTerms ?? []),
              ...expandWithSynonyms(opts.query ?? '', ranking.synonyms),
            ],
            priors: [...(opts.priors ?? []), ranking.prior],
          });
      if (!cacheHit) {
        if (packCache.size >= 64) {
          const first = packCache.keys().next().value;
          if (first !== undefined) packCache.delete(first);
        }
        packCache.set(cacheKey, { version: store.dataVersion(), pack });
      }
      const queryEcho = (opts.query ?? opts.id ?? pack.query ?? '').trim();
      const hits = hitsFromPack(pack);
      const assembly = assemblyFromPack(pack);
      if (opts.auditLog !== false) {
        await appendSearchQueryLog(vault.auditDir, {
          kind: 'pack',
          query: queryEcho,
          project: opts.project,
          type: opts.type,
          resultCount: (pack.focus ? 1 : 0) + pack.alternatives.length,
          topHits: hits.slice(0, 5),
          hits,
          empty: !pack.focus,
          latencyMs: Date.now() - started,
          source: opts.source ?? 'engine',
          focusId: pack.focus?.id ?? null,
          cacheHit,
          ...(pack.trace?.channels ? { channels: pack.trace.channels } : {}),
          ...(pack.hints.length > 0 ? { hints: pack.hints } : {}),
          assembly,
        });
      }
      return pack;
    },
  };
}

export type { QueryEngine, SearchQuery, SearchResult, SearchTrace };
