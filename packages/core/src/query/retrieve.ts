import type { FreshnessJudge } from '@kmind/freshness-judge';
import type { KnowledgeAsset } from '@kmind/shared';
import type { SqliteStore } from '../storage/sqlite-store.js';
import type { Embedder } from '../embedding/types.js';
import { defaultEmbedder } from '../embedding/resolve.js';
import { applyReadFreshness } from '../lifecycle/apply-freshness.js';
import { omitPendingMineDrafts } from '../experience/auto-review.js';
import {
  scenarioMatchBoost,
  titleMatchBoost,
} from '../experience/pattern-contract.js';
import { fulltextSearch } from './fulltext.js';
import { semanticSearch } from './semantic.js';
import { rrfFuse, type RankedList } from './hybrid.js';
import type { SearchQuery, SearchResult } from './types.js';
import { entityChannel } from './entity-channel.js';
import { personalizedPageRank } from './ppr.js';
import { recordClassHit } from '../ontology/reason.js';

/** Per-channel RRF weights; a channel with weight 0 is skipped. */
export interface ChannelWeights {
  fulltext: number;
  semantic: number;
  graph: number;
  entity: number;
  anchor: number;
}

/** Defaults: lexical leads; dense counts more when it is a real model. */
export function defaultChannelWeights(embedder: Embedder | null): ChannelWeights {
  return {
    fulltext: 1.0,
    semantic: embedder ? (embedder.local ? 0.4 : 1.0) : 0,
    graph: 0.45,
    entity: 0.8,
    anchor: 1.2,
  };
}

/**
 * Extra ranked list produced outside the core lexical/dense channels
 * (entity linking, code anchors, …). Seeds may also come from these.
 */
export type ExtraChannel = (
  store: SqliteStore,
  q: RetrieveQuery,
  fetchLimit: number,
) => Promise<{ list: RankedList | null; hints?: string[] }>;

/** Multiplicative per-card prior (applied after fusion). */
export type CardPrior = (asset: KnowledgeAsset) => number;

export interface RetrieveQuery extends SearchQuery {
  filterStale?: boolean;
  modelConfidence?: number;
  judge?: FreshnessJudge | null;
  /** `null` disables the dense channel; omit for the offline default. */
  embedder?: Embedder | null;
  weights?: Partial<ChannelWeights>;
  extraChannels?: ExtraChannel[];
  /** Graph expansion from fused seeds (default true). */
  graph?: boolean;
  /** Relation-type multipliers for graph expansion. */
  relationWeights?: Record<string, number>;
  priors?: CardPrior[];
  /** Asset ids to drop before truncation (session working-set dedup). */
  excludeIds?: string[];
  /** Extra FTS OR terms (synonyms / entity aliases). */
  extraTerms?: string[];
  /** Expand built-in zh↔en aliases into extraTerms (default true). */
  aliases?: boolean;
  /** Touched files, forwarded to the entity channel. */
  files?: string[];
}

export interface RetrieveResult {
  hits: SearchResult[];
  hints: string[];
  /** Pre-freshness candidate count per channel (diagnostics / eval). */
  channels: Partial<Record<SearchResult['matchedBy'][number], number>>;
}

/** Relation multipliers for graph expansion: causal/evidence edges carry more. */
export const DEFAULT_RELATION_WEIGHTS: Record<string, number> = {
  solves: 1.0,
  verifies: 0.9,
  results_in: 0.8,
  derives_from: 0.7,
  part_of: 0.7,
  contradicts: 0.6,
  related_to: 0.5,
  mentions: 0.4,
  supersedes: 0.2,
};

const GRAPH_SEEDS = 5;

function matchesFilter(asset: KnowledgeAsset, q: SearchQuery): boolean {
  if (q.project && asset.project !== q.project) return false;
  if (q.type && asset.type !== q.type) return false;
  if (q.status && asset.status !== q.status) return false;
  if (q.minConfidence !== undefined && asset.confidence < q.minConfidence) return false;
  if (q.tags?.length && !q.tags.every((t) => (asset.tags ?? []).includes(t))) return false;
  return true;
}

/**
 * Lexical guard: the top bm25 hits stay inside the returned window. Dense
 * fusion may reorder them, but a card whose title names the query's rare
 * term must not be pushed out of the pack by semantic neighbours.
 */
function preserveLexicalHead(
  visible: SearchResult[],
  lexical: SearchResult[],
  limit: number,
  exclude: Set<string>,
): SearchResult[] {
  // recall@5 counts the first five hits, so the guard protects that window.
  const window = Math.min(limit, 5);
  if (window < 2) return visible.slice(0, limit);
  const guardedIds = new Set(
    lexical
      .slice(0, window)
      .filter((h) => !exclude.has(h.asset.id))
      .map((h) => h.asset.id),
  );
  const head = visible.slice(0, window);
  const present = new Set(head.map((h) => h.asset.id));
  const missing = visible.filter((h) => guardedIds.has(h.asset.id) && !present.has(h.asset.id));
  if (missing.length === 0) return visible.slice(0, limit);
  // Keep rank 1 (focus) and every guarded hit already in the window; refill the
  // remaining slots in fused order. Rebuilding avoids one promotion evicting another.
  const kept: SearchResult[] = [];
  for (const [i, hit] of head.entries()) {
    if (i === 0 || guardedIds.has(hit.asset.id)) kept.push(hit);
  }
  const chosen = new Set(kept.map((h) => h.asset.id));
  for (const hit of missing) {
    if (kept.length >= window) break;
    if (chosen.has(hit.asset.id)) continue;
    kept.push(hit);
    chosen.add(hit.asset.id);
  }
  for (const hit of head) {
    if (kept.length >= window) break;
    if (chosen.has(hit.asset.id)) continue;
    kept.push(hit);
    chosen.add(hit.asset.id);
  }
  const rest = visible.filter((h) => !chosen.has(h.asset.id));
  return [...kept, ...rest].slice(0, limit);
}

/** Tail cards keep their graph order; priors only break exact ties downward. */
function applyTailPriors(tail: SearchResult[], priors: CardPrior[]): SearchResult[] {
  const max = Math.max(1e-9, ...tail.map((t) => t.score));
  return tail
    .map((r) => {
      let score = (r.score / max) * 1e-3;
      for (const p of priors) score *= Math.min(1, p(r.asset));
      return { ...r, score };
    })
    .sort((a, b) => b.score - a.score);
}

/**
 * Terms developers use interchangeably with the English vocabulary of the
 * cards. Expanded as extra OR terms, never replacing the original query.
 */
const ALIASES: ReadonlyArray<[RegExp, string[]]> = [
  [/沉淀|入库|写进知识库|记到知识库/, ['capture']],
  [/命令行/, ['cli']],
  [/采用|采纳/, ['appliedRate']],
  [/重建索引/, ['reindex']],
  [/锚点/, ['anchor']],
  [/本体/, ['ontology']],
  [/时效/, ['freshness']],
  [/过期/, ['expiresAt', 'freshness']],
  [/是否完整|coverage/, ['coverage']],
];

/** Alias expansions triggered by `query` (deduplicated). */
export function expandAliases(query: string): string[] {
  const out: string[] = [];
  for (const [re, terms] of ALIASES) {
    if (!re.test(query)) continue;
    for (const t of terms) if (!out.includes(t)) out.push(t);
  }
  return out;
}

/** Built-in priors: manual captures up, raw session cards down, scenario and title match up. */
export function basePriors(query: string): CardPrior[] {
  return [
    (a) => (a.source.terminal === 'manual' ? 1.35 : 1),
    (a) => (a.source.rawPath.startsWith('sessions/') ? 0.55 : 1),
    (a) => (query ? scenarioMatchBoost(query, a) : 1),
    (a) => (query ? titleMatchBoost(query, a) : 1),
  ];
}

/**
 * Single retrieval path for search, pack and eval: lexical (bm25) + dense
 * + optional extra channels → weighted RRF → graph expansion → second
 * fusion → priors → freshness view → drafts filter → truncate.
 */
export async function retrieve(
  store: SqliteStore,
  q: RetrieveQuery,
): Promise<RetrieveResult> {
  const limit = q.limit ?? 10;
  const fetchLimit = Math.min(60, Math.max(limit * 4, 20));
  const embedder = q.embedder === undefined ? defaultEmbedder() : q.embedder;
  const weights = { ...defaultChannelWeights(embedder), ...(q.weights ?? {}) };
  const hints: string[] = [];
  const base: SearchQuery = { ...q, limit: fetchLimit };
  const aliasTerms = q.aliases === false ? [] : expandAliases(q.query ?? '');
  const extraTerms = [...new Set([...(q.extraTerms ?? []), ...aliasTerms])];

  const semanticPromise: Promise<SearchResult[]> =
    embedder && weights.semantic > 0
      ? semanticSearch(store, base, embedder).catch(() => {
          hints.push(`semantic_unavailable:${embedder.id}`);
          return [];
        })
      : Promise.resolve([]);
  const [fulltext, semantic] = await Promise.all([
    weights.fulltext > 0
      ? fulltextSearch(store, { ...base, extraTerms })
      : Promise.resolve([]),
    semanticPromise,
  ]);
  const extraFns = [
    ...(q.weights?.entity === 0 ? [] : [entityChannel]),
    ...(q.extraChannels ?? []),
  ];
  const extras = await Promise.all(
    extraFns.map((ch) =>
      ch(store, q, fetchLimit).catch(() => ({ list: null, hints: ['channel_failed'] })),
    ),
  );

  const lists: RankedList[] = [
    { channel: 'fulltext', weight: weights.fulltext, hits: fulltext },
    { channel: 'semantic', weight: weights.semantic, hits: semantic },
  ];
  for (const ex of extras) {
    if (ex.hints) hints.push(...ex.hints);
    if (!ex.list) continue;
    const w = weights[ex.list.channel as keyof ChannelWeights] ?? ex.list.weight;
    lists.push({ ...ex.list, weight: w });
  }

  let fused = rrfFuse(lists);
  const channels: RetrieveResult['channels'] = {};
  for (const l of lists) if (l.hits.length) channels[l.channel] = l.hits.length;

  // Graph expansion is context, not evidence that the query matched the card.
  // A neighbor the query itself retrieved gets a multiplicative boost; a
  // neighbor no channel retrieved only fills the tail. On a densely linked
  // vault the alternative (graph as an equal RRF channel) let hub cards
  // hijack focus: real-vault MRR fell from 0.80 to 0.39.
  const direct = new Set(lists.flatMap((l) => l.hits.map((h) => h.asset.id)));
  const tail: SearchResult[] = [];
  if (q.graph !== false && weights.graph > 0 && fused.length > 0) {
    const graph = await personalizedPageRank(store, fused.slice(0, GRAPH_SEEDS), fetchLimit);
    const filteredGraph = graph.filter((g) => matchesFilter(g.asset, q));
    if (filteredGraph.length > 0) {
      channels.graph = filteredGraph.length;
      const neighbors = new Set(filteredGraph.map((g) => g.asset.id));
      fused = fused.map((r) =>
        neighbors.has(r.asset.id) && !r.matchedBy.includes('graph')
          ? { ...r, matchedBy: [...r.matchedBy, 'graph' as const] }
          : r,
      );
      for (const g of filteredGraph) if (!direct.has(g.asset.id)) tail.push(g);
    }
  }

  const priorQuery = [q.query ?? '', ...aliasTerms].filter(Boolean).join(' ');
  const priors = [...basePriors(priorQuery), ...(q.priors ?? [])];
  const exclude = new Set(q.excludeIds ?? []);
  const scored = fused
    .filter((r) => !exclude.has(r.asset.id))
    .map((r) => {
      let score = r.score;
      for (const p of priors) score *= p(r.asset);
      return { ...r, score };
    })
    .sort((a, b) => b.score - a.score);
  scored.push(...applyTailPriors(tail, priors));

  const visible = omitPendingMineDrafts(
    await applyReadFreshness(store, scored, {
      asOf: q.asOf,
      includeStale: q.includeStale,
      explicitStatus: Boolean(q.status),
      filterStale: q.filterStale,
      judge: q.judge,
      modelConfidence: q.modelConfidence,
    }),
    q.status,
  );
  const hits = preserveLexicalHead(visible, fulltext, limit, exclude);
  for (const hit of hits) recordClassHit(hit.asset.ontologyClass);
  return { hits, hints, channels };
}
