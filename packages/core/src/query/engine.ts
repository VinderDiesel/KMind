import { KnowledgeAssetIdPattern, type KnowledgeAsset } from '@kmind/shared';
import path from 'node:path';
import { promises as fs, constants as fsConstants } from 'node:fs';
import { spawnSync } from 'node:child_process';
import type { FreshnessJudge } from '@kmind/freshness-judge';
import type { Vault } from '../storage/vault.js';
import { SqliteStore } from '../storage/sqlite-store.js';
import { appendSearchQueryLog } from '../observability/search-query-log.js';
import { fulltextSearch } from './fulltext.js';
import { semanticSearch } from './semantic.js';
import { graphNeighborhoodSearch, graphQuery } from './graph.js';
import { hybridSearch } from './hybrid.js';
import { scenarioMatchBoost } from '../experience/pattern-contract.js';
import type { QueryEngine, SearchQuery, SearchResult } from './types.js';
import { getProblemStatus } from './problem-status.js';
import { inferCodeRootFromVault } from './anchor-fs.js';
import { assessCoverageWithProtocol } from './coverage-with-protocol.js';
import { buildContextPack } from './context-pack.js';
import { applyReadFreshness } from '../lifecycle/apply-freshness.js';
import { omitPendingMineDrafts } from '../experience/auto-review.js';
import {
  isCurrentView,
  isVisibleAt,
  parseAsOf,
} from '../lifecycle/freshness.js';
import { loadFreshnessRuntime } from '../lifecycle/freshness-runtime.js';

export interface QueryEngineOptions {
  /** `null` skips artifact loading. Omit to load when weights exist. */
  judge?: FreshnessJudge | null;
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
  return {
    async search(q: SearchQuery): Promise<SearchResult[]> {
      const started = Date.now();
      const limit = q.limit ?? 10;
      const trimmed = q.query?.trim() ?? '';
      let results: SearchResult[] = [];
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
            return results;
          }
        }
        const fetchLimit = Math.min(40, Math.max(limit, limit * 4));
        const [fulltext, semantic] = await Promise.all([
          fulltextSearch(store, { ...q, limit: fetchLimit }),
          semanticSearch(store, { ...q, limit: fetchLimit }),
        ]);
        const seedIds = fulltext.slice(0, 3).map((r) => r.asset.id);
        const graph = await graphNeighborhoodSearch(store, seedIds, 1);
        const fused = hybridSearch({ fulltext, semantic, graph })
          .map((r) => {
            let score = r.score;
            if (r.asset.source.terminal === 'manual') {
              score *= 1.35;
            }
            if (r.asset.source.rawPath.startsWith('sessions/')) {
              score *= 0.55;
            }
            if (q.query) {
              score *= scenarioMatchBoost(q.query, r.asset);
            }
            return { ...r, score };
          })
          .sort((a, b) => b.score - a.score);
        results = omitPendingMineDrafts(
          await applyReadFreshness(store, fused, {
            now,
            asOf: q.asOf,
            includeStale: q.includeStale,
            explicitStatus: Boolean(q.status),
            filterStale: runtime.filterStale,
            judge,
            modelConfidence: runtime.modelConfidence,
          }),
          q.status,
        ).slice(0, limit);
        return results;
      } finally {
        if (q.auditLog !== false) {
          await appendSearchQueryLog(vault.auditDir, {
            kind: 'search',
            query: trimmed,
            project: q.project,
            type: q.type,
            limit,
            resultCount: results.length,
            topHits: results.slice(0, 5).map((r) => ({
              id: r.asset.id,
              score: r.score,
              matchedBy: r.matchedBy,
              title: r.asset.title,
            })),
            empty: results.length === 0,
            latencyMs: Date.now() - started,
            source: q.source ?? 'engine',
          });
        }
      }
    },

    async getById(id: string): Promise<KnowledgeAsset | null> {
      return store.getAsset(id);
    },

    async related(id: string, depth = 1): Promise<KnowledgeAsset[]> {
      const ids = await store.getRelated(id, Math.min(depth, 5));
      const assets: KnowledgeAsset[] = [];
      for (const rid of ids) {
        const a = await store.getAsset(rid);
        if (a) assets.push(a);
      }
      return assets;
    },

    async graphQuery(cypherLike: string): Promise<unknown[]> {
      return graphQuery(store, cypherLike);
    },

    async status(): Promise<Record<string, unknown>> {
      return {
        vaultPath: vault.root,
        assetCount: await store.countAssets(),
        lastCompileAt: await store.getLastCompileTime(),
        compileState: await store.getCompileState(),
        channels: await probeChannels(vault.root),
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
      const pack = await buildContextPack(store, packOpts);
      const queryEcho = (opts.query ?? opts.id ?? pack.query ?? '').trim();
      const topHits = [
        ...(pack.focus
          ? [{ id: pack.focus.id, score: 1, title: pack.focus.title }]
          : []),
        ...pack.alternatives.slice(0, 4).map((a) => ({
          id: a.id,
          score: a.score,
          matchedBy: a.matchedBy,
          title: a.title,
        })),
      ];
      if (opts.auditLog !== false) {
        await appendSearchQueryLog(vault.auditDir, {
          kind: 'pack',
          query: queryEcho,
          project: opts.project,
          type: opts.type,
          resultCount: (pack.focus ? 1 : 0) + pack.alternatives.length,
          topHits,
          empty: !pack.focus,
          latencyMs: Date.now() - started,
          source: opts.source ?? 'engine',
          focusId: pack.focus?.id ?? null,
        });
      }
      return pack;
    },
  };
}

export type { QueryEngine, SearchQuery, SearchResult };
