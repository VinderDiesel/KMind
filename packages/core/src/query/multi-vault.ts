import type { ContextPack, KnowledgeAsset } from '@kmind/shared';
import type { Vault } from '../storage/vault.js';
import { appendSearchQueryLog } from '../observability/search-query-log.js';
import {
  assemblyFromPack,
  hitsFromPack,
  hitsFromSearchResults,
} from './query-log.js';
import type { BuildContextPackOptions } from './context-pack.js';
import type {
  QueryEngine,
  SearchQuery,
  SearchResult,
  SearchTrace,
  VaultScopeLabel,
} from './types.js';
import { enforcePackBudget } from './pack-budget.js';

export interface VaultHolder {
  vault: Vault;
  engine: QueryEngine;
  name: VaultScopeLabel;
}

export interface ScopedQueryEngineOptions {
  project?: VaultHolder;
  personal?: VaultHolder;
  personalWeight?: number;
  rrfK?: number;
  personalMaxRatio?: number;
  /** Default search scope when caller does not pass scope. */
  defaultScope?: 'all' | 'project' | 'personal';
}

export type SearchScope = 'all' | 'project' | 'personal';

function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function titleTokens(title: string): Set<string> {
  return new Set(
    normalizeTitle(title)
      .split(' ')
      .filter((t) => t.length >= 2),
  );
}

/** Jaccard similarity on normalized title tokens. */
export function titleJaccard(a: string, b: string): number {
  const ta = titleTokens(a);
  const tb = titleTokens(b);
  if (ta.size === 0 && tb.size === 0) return 1;
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) {
    if (tb.has(t)) inter += 1;
  }
  const union = ta.size + tb.size - inter;
  return union === 0 ? 0 : inter / union;
}

function tagVault(
  rows: SearchResult[],
  label: VaultScopeLabel,
  vaultRoot: string,
): SearchResult[] {
  return rows.map((r) => ({
    ...r,
    vault: label,
    vaultRoot,
  }));
}

/**
 * Reciprocal Rank Fusion across project + personal engines.
 */
export function fuseRrf(
  projectHits: SearchResult[],
  personalHits: SearchResult[],
  options: {
    limit: number;
    personalWeight: number;
    rrfK: number;
    personalMaxRatio: number;
  },
): { results: SearchResult[]; hints: string[] } {
  const hints: string[] = [];
  const { limit, personalWeight, rrfK, personalMaxRatio } = options;
  const scores = new Map<
    string,
    { row: SearchResult; score: number; rankSources: string[] }
  >();

  // Normalize hybrid across BOTH vaults so a strong scenarioMatchBoost on [E]
  // can outrank a weak project #1 (per-list max would always make each #1 = 1.0).
  const globalMaxHybrid = Math.max(
    1e-9,
    ...projectHits.map((r) => r.score),
    ...personalHits.map((r) => r.score),
  );

  const add = (rows: SearchResult[], weight: number, source: string) => {
    rows.forEach((row, idx) => {
      const key = `${row.vault ?? source}:${row.asset.id}`;
      const hybridNorm = row.score / globalMaxHybrid;
      const rrf =
        weight * (1 / (rrfK + idx + 1)) * (0.65 + 0.35 * hybridNorm);
      const prev = scores.get(key);
      if (prev) {
        prev.score += rrf;
        prev.rankSources.push(source);
        if (row.score > prev.row.score) prev.row = row;
      } else {
        scores.set(key, {
          row,
          score: rrf,
          rankSources: [source],
        });
      }
    });
  };

  add(projectHits, 1, 'project');
  add(personalHits, personalWeight, 'personal');

  let ranked = [...scores.values()]
    .map((v) => ({
      ...v.row,
      score: v.score,
    }))
    .sort((a, b) => b.score - a.score);

  // Cross-vault collapse: same type + title Jaccard ≥ 0.9 → keep project.
  const kept: SearchResult[] = [];
  for (const row of ranked) {
    const dup = kept.find(
      (k) =>
        k.vault !== row.vault &&
        k.asset.type === row.asset.type &&
        titleJaccard(k.asset.title, row.asset.title) >= 0.9,
    );
    if (dup) {
      if (row.vault === 'personal' && dup.vault === 'project') {
        hints.push(
          `cross_vault_dedupe: kept project ${dup.asset.id}, folded personal ${row.asset.id}`,
        );
        continue;
      }
      if (row.vault === 'project' && dup.vault === 'personal') {
        const idx = kept.indexOf(dup);
        kept[idx] = row;
        hints.push(
          `cross_vault_dedupe: kept project ${row.asset.id}, folded personal ${dup.asset.id}`,
        );
        continue;
      }
    }
    kept.push(row);
  }
  ranked = kept;

  const personalCap = Math.max(0, Math.ceil(limit * personalMaxRatio));
  const out: SearchResult[] = [];
  let personalCount = 0;
  for (const row of ranked) {
    if (out.length >= limit) break;
    if (row.vault === 'personal') {
      if (personalCount >= personalCap) continue;
      personalCount += 1;
    }
    out.push(row);
  }
  return { results: out, hints };
}

function holdersForScope(
  options: ScopedQueryEngineOptions,
  scope: SearchScope,
): VaultHolder[] {
  const list: VaultHolder[] = [];
  if (scope === 'all' || scope === 'project') {
    if (options.project) list.push(options.project);
  }
  if (scope === 'all' || scope === 'personal') {
    if (options.personal) list.push(options.personal);
  }
  return list;
}

/**
 * QueryEngine that merges project + personal vaults at recall time (not write time).
 */
export function createScopedQueryEngine(
  options: ScopedQueryEngineOptions,
): QueryEngine {
  const personalWeight = options.personalWeight ?? 0.85;
  const rrfK = options.rrfK ?? 60;
  const personalMaxRatio = options.personalMaxRatio ?? 0.5;
  const defaultScope = options.defaultScope ?? 'all';

  const primary: VaultHolder =
    options.project ??
    options.personal ??
    (() => {
      throw new Error('createScopedQueryEngine requires project and/or personal');
    })();

  async function resolveScope(
    explicit?: SearchScope,
  ): Promise<{ scope: SearchScope; holders: VaultHolder[] }> {
    const scope = explicit ?? defaultScope;
    let holders = holdersForScope(options, scope);
    if (holders.length === 0 && scope === 'all') {
      holders = holdersForScope(options, options.project ? 'project' : 'personal');
    }
    return { scope, holders };
  }

  async function searchHolder(
    engine: QueryEngine,
    q: SearchQuery,
  ): Promise<SearchTrace> {
    if (engine.searchDetailed) return engine.searchDetailed(q);
    return { hits: await engine.search(q) };
  }

  async function scopedSearchDetailed(
    q: SearchQuery & { scope?: SearchScope },
  ): Promise<SearchTrace> {
    const started = Date.now();
    const limit = q.limit ?? 10;
    const { scope, holders } = await resolveScope(q.scope);

    const fetchLimit = Math.min(40, Math.max(limit, limit * 4));
    const traces = await Promise.all(
      holders.map(async (h) => {
        const qForVault: SearchQuery = {
          ...q,
          project: h.name === 'personal' ? undefined : q.project,
          limit: fetchLimit,
          source: q.source ?? 'scoped-engine',
          auditLog: false,
        };
        const trace = await searchHolder(h.engine, qForVault);
        return {
          name: h.name,
          hits: tagVault(trace.hits, h.name, h.vault.root),
          channels: trace.channels,
          hints: trace.hints,
        };
      }),
    );

    const projectHits =
      traces.find((t) => t.name === 'project')?.hits ?? [];
    const personalHits =
      traces.find((t) => t.name === 'personal')?.hits ?? [];

    let results: SearchResult[];
    if (holders.length <= 1) {
      results = [...projectHits, ...personalHits].slice(0, limit);
    } else {
      results = fuseRrf(projectHits, personalHits, {
        limit,
        personalWeight,
        rrfK,
        personalMaxRatio,
      }).results;
    }

    const personalHitCount = results.filter((r) => r.vault === 'personal')
      .length;
    const channels = mergeChannelCounts(traces.map((t) => t.channels));
    const channelsByVault: Record<string, Record<string, number>> = {};
    for (const t of traces) {
      if (t.channels && Object.keys(t.channels).length > 0) {
        channelsByVault[t.name] = t.channels;
      }
    }
    const hints = [
      ...new Set(traces.flatMap((t) => t.hints ?? [])),
    ];
    if (q.auditLog !== false) {
      const hits = hitsFromSearchResults(results);
      await appendSearchQueryLog(primary.vault.auditDir, {
        kind: 'search',
        query: q.query?.trim() ?? '',
        project: q.project,
        type: q.type,
        limit,
        resultCount: results.length,
        topHits: hits.slice(0, 5),
        hits,
        empty: results.length === 0,
        latencyMs: Date.now() - started,
        source: q.source ?? 'scoped-engine',
        scope,
        vaults: holders.map((h) => h.vault.root),
        personalHitCount,
        ...(channels ? { channels } : {}),
        ...(Object.keys(channelsByVault).length > 0
          ? { channelsByVault }
          : {}),
        ...(hints.length > 0 ? { hints } : {}),
      });
    }
    return {
      hits: results,
      ...(channels ? { channels } : {}),
      ...(Object.keys(channelsByVault).length > 0 ? { channelsByVault } : {}),
      ...(hints.length > 0 ? { hints } : {}),
    };
  }

  async function scopedSearch(
    q: SearchQuery & { scope?: SearchScope },
  ): Promise<SearchResult[]> {
    return (await scopedSearchDetailed(q)).hits;
  }

  return {
    search: scopedSearch,
    searchDetailed: scopedSearchDetailed,

    async getById(id: string): Promise<KnowledgeAsset | null> {
      if (options.project) {
        const a = await options.project.engine.getById(id);
        if (a) return a;
      }
      if (options.personal) {
        return options.personal.engine.getById(id);
      }
      return null;
    },

    async related(id: string, depth = 1): Promise<KnowledgeAsset[]> {
      if (options.project) {
        const fromProject = await options.project.engine.related(id, depth);
        if (fromProject.length > 0) return fromProject;
      }
      if (options.personal) {
        return options.personal.engine.related(id, depth);
      }
      return [];
    },

    async graphQuery(cypherLike: string): Promise<unknown[]> {
      return primary.engine.graphQuery(cypherLike);
    },

    async status(): Promise<Record<string, unknown>> {
      const base = await primary.engine.status();
      return {
        ...base,
        scoped: true,
        projectVault: options.project?.vault.root ?? null,
        personalVault: options.personal?.vault.root ?? null,
        personalVaultAvailable: Boolean(options.personal),
      };
    },

    async problemStatus(problemId: string): Promise<unknown> {
      return primary.engine.problemStatus(problemId);
    },

    async coverage(opts: {
      project: string;
      topic?: string;
      hubId?: string;
    }): Promise<unknown> {
      return primary.engine.coverage(opts);
    },

    async pack(
      opts: BuildContextPackOptions & { scope?: SearchScope },
    ): Promise<ContextPack> {
      const started = Date.now();
      const { scope, holders } = await resolveScope(opts.scope);
      const hints: string[] = [];
      if (!options.personal) {
        hints.push('personal_vault_unavailable');
      }

      const limit = Math.max((opts.alternativeLimit ?? 5) + 1, 6);
      const q: SearchQuery & { scope?: SearchScope } = {
        query: opts.query ?? opts.id ?? '',
        project: opts.project,
        type: opts.type,
        limit,
        includeStale: opts.includeStale,
        asOf: opts.asOf,
        source: opts.source ?? 'scoped-pack',
        scope,
      };

      const childPackOpts = { ...opts, auditLog: false as const };

      if (opts.id?.trim()) {
        const id = opts.id.trim();
        if (options.project) {
          const a = await options.project.engine.getById(id);
          if (a) {
            const pack = await options.project.engine.pack(childPackOpts);
            const labeled = enforcePackBudget(
              annotatePackVault(pack, 'project', hints),
              { maxChars: opts.maxChars, detail: opts.detail },
            );
            await appendScopedPackLog({
              auditDir: primary.vault.auditDir,
              pack: labeled,
              query: id,
              project: opts.project,
              type: opts.type,
              started,
              source: opts.source ?? 'scoped-pack',
              scope,
              vaults: holders.map((h) => h.vault.root),
              personalHitCount: 0,
            });
            return labeled;
          }
        }
        if (options.personal) {
          const a = await options.personal.engine.getById(id);
          if (a) {
            const pack = await options.personal.engine.pack(childPackOpts);
            const labeled = enforcePackBudget(
              annotatePackVault(pack, 'personal', hints),
              { maxChars: opts.maxChars, detail: opts.detail },
            );
            await appendScopedPackLog({
              auditDir: primary.vault.auditDir,
              pack: labeled,
              query: id,
              project: opts.project,
              type: opts.type,
              started,
              source: opts.source ?? 'scoped-pack',
              scope,
              vaults: holders.map((h) => h.vault.root),
              personalHitCount: 1,
            });
            return labeled;
          }
        }
      }

      // Resolve focus silently; parent writes a single pack audit line below.
      const fusedTrace = await scopedSearchDetailed({ ...q, auditLog: false });
      const fused = fusedTrace.hits;
      if (fused.length === 0) {
        const empty = await primary.engine.pack({
          ...childPackOpts,
          query: opts.query,
        });
        const mergedHints = [
          ...empty.hints,
          ...hints,
          ...(scope === 'all' && !options.personal
            ? ['personal_vault_unavailable']
            : []),
        ];
        const emptyWithHints = {
          ...empty,
          hints: [...new Set(mergedHints)],
        };
        const budgeted = enforcePackBudget(emptyWithHints, {
          maxChars: opts.maxChars,
          detail: opts.detail,
        });
        await appendScopedPackLog({
          auditDir: primary.vault.auditDir,
          pack: budgeted,
          query: (opts.query ?? '').trim(),
          project: opts.project,
          type: opts.type,
          started,
          source: opts.source ?? 'scoped-pack',
          scope,
          vaults: holders.map((h) => h.vault.root),
          personalHitCount: 0,
          channels: fusedTrace.channels,
          channelsByVault: fusedTrace.channelsByVault,
          retrieveHints: fusedTrace.hints,
        });
        return budgeted;
      }

      const top = fused[0]!;
      const owner =
        top.vault === 'personal' ? options.personal : options.project;
      const packEngine = owner?.engine ?? primary.engine;
      const pack = await packEngine.pack({
        ...childPackOpts,
        id: top.asset.id,
        query: undefined,
      });

      const crossAlts = fused.slice(1, 4).map((r) => ({
        id: r.asset.id,
        title: r.asset.title,
        type: r.asset.type,
        score: r.score,
        matchedBy: r.matchedBy,
        vault: r.vault,
      }));
      const existingIds = new Set([
        ...(pack.focus ? [pack.focus.id] : []),
        ...pack.alternatives.map((a) => a.id),
      ]);
      for (const alt of crossAlts) {
        if (existingIds.has(alt.id)) continue;
        pack.alternatives.push(alt);
        existingIds.add(alt.id);
      }
      if (crossAlts.some((a) => a.vault && a.vault !== top.vault)) {
        hints.push('cross_vault_alternatives');
      }

      const labeled = enforcePackBudget(
        annotatePackVault(pack, top.vault ?? 'project', hints),
        { maxChars: opts.maxChars, detail: opts.detail },
      );
      const personalHitCount = fused.filter((r) => r.vault === 'personal')
        .length;
      await appendScopedPackLog({
        auditDir: primary.vault.auditDir,
        pack: labeled,
        query: (opts.query ?? opts.id ?? '').trim(),
        project: opts.project,
        type: opts.type,
        started,
        source: opts.source ?? 'scoped-pack',
        scope,
        vaults: holders.map((h) => h.vault.root),
        personalHitCount,
        focusMatchedBy: top.matchedBy,
        assemblyMode: 'query',
        channels: fusedTrace.channels,
        channelsByVault: fusedTrace.channelsByVault,
        retrieveHints: fusedTrace.hints,
      });
      return labeled;
    },
  };
}

async function appendScopedPackLog(input: {
  auditDir: string;
  pack: ContextPack;
  query: string;
  project?: string;
  type?: string;
  started: number;
  source: string;
  scope: string;
  vaults: string[];
  personalHitCount: number;
  focusMatchedBy?: SearchResult['matchedBy'];
  assemblyMode?: 'id' | 'query' | 'empty';
  channels?: Record<string, number>;
  channelsByVault?: Record<string, Record<string, number>>;
  retrieveHints?: string[];
}): Promise<void> {
  const hits = hitsFromPack(input.pack);
  if (input.focusMatchedBy?.length && hits[0]) {
    hits[0] = { ...hits[0], matchedBy: input.focusMatchedBy };
  }
  const assembly = assemblyFromPack(input.pack);
  if (input.assemblyMode) assembly.mode = input.assemblyMode;
  if (input.focusMatchedBy?.length) assembly.focusMatchedBy = input.focusMatchedBy;
  await appendSearchQueryLog(input.auditDir, {
    kind: 'pack',
    query: input.query,
    project: input.project,
    type: input.type,
    resultCount: (input.pack.focus ? 1 : 0) + input.pack.alternatives.length,
    topHits: hits.slice(0, 5),
    hits,
    empty: !input.pack.focus,
    latencyMs: Date.now() - input.started,
    source: input.source,
    focusId: input.pack.focus?.id ?? null,
    scope: input.scope,
    vaults: input.vaults,
    personalHitCount: input.personalHitCount,
    ...(input.channels
      ? { channels: input.channels }
      : input.pack.trace?.channels
        ? { channels: input.pack.trace.channels }
        : {}),
    ...(input.channelsByVault ? { channelsByVault: input.channelsByVault } : {}),
    ...(() => {
      const hints = [
        ...new Set([...(input.pack.hints ?? []), ...(input.retrieveHints ?? [])]),
      ];
      return hints.length > 0 ? { hints } : {};
    })(),
    assembly,
  });
}

function mergeChannelCounts(
  parts: Array<Record<string, number> | undefined>,
): Record<string, number> | undefined {
  const out: Record<string, number> = {};
  for (const part of parts) {
    if (!part) continue;
    for (const [key, n] of Object.entries(part)) {
      out[key] = (out[key] ?? 0) + n;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function annotatePackVault(
  pack: ContextPack,
  vault: VaultScopeLabel,
  extraHints: string[],
): ContextPack {
  const focus = pack.focus
    ? { ...pack.focus, vault: pack.focus.vault ?? vault }
    : null;
  const alternatives = pack.alternatives.map((a) => ({
    ...a,
    vault: a.vault ?? vault,
  }));
  return {
    ...pack,
    focus,
    alternatives,
    hints: [...pack.hints, ...extraHints.filter((h) => !pack.hints.includes(h))],
  };
}
