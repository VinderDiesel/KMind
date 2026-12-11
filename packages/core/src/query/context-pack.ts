import {
  ContextPackSchema,
  CONTEXT_PACK_VERSION,
  KnowledgeAssetIdPattern,
  type ContextPack,
  type KnowledgeAsset,
  type PackAssetBrief,
} from '@kmind/shared';
import type { FreshnessJudge } from '@kmind/freshness-judge';
import { extractCodeAnchors, readCodeAnchors } from '../compiler/code-anchors.js';
import type { SqliteStore } from '../storage/sqlite-store.js';
import { buildEgoGraph } from './ego.js';
import { hybridSearch } from './hybrid.js';
import { fulltextSearch } from './fulltext.js';
import { semanticSearch } from './semantic.js';
import { graphNeighborhoodSearch } from './graph.js';
import { getProblemStatus } from './problem-status.js';
import type { SearchQuery } from './types.js';
import { applyReadFreshness } from '../lifecycle/apply-freshness.js';
import {
  isPendingMineDraft,
  omitPendingMineDrafts,
} from '../experience/auto-review.js';
import { isCurrentView, isVisibleAt, parseAsOf } from '../lifecycle/freshness.js';

export interface BuildContextPackOptions {
  /** Exact asset id (k-YYYY-MM-DD-NNN). Wins over query when both set. */
  id?: string;
  /** Hybrid search query when id is absent. */
  query?: string;
  project?: string;
  type?: SearchQuery['type'];
  /** Ego hop depth (default 1, max 3 for pack). */
  depth?: number;
  /** Max neighborhood nodes (default 24). */
  neighborCap?: number;
  /** Max focus/related body excerpt chars (default 1200). */
  bodyMaxChars?: number;
  /** Max alternative search hits (default 5). */
  alternativeLimit?: number;
  /**
   * Optional caller channel for `audit/search-queries/` logs
   * (e.g. `cli` | `mcp` | `ui`).
   */
  source?: string;
  /**
   * Absolute code root for Codegraph / co-cite (ADR-003).
   * When set with vault config, pack fills `anchorImpact`.
   */
  codeRoot?: string;
  codegraphEnabled?: boolean;
  codegraphCommand?: string;
  codegraphTimeoutMs?: number;
  callersLimit?: number;
  coCiteLimit?: number;
  /** Inject client for tests. */
  codegraphClient?: import('../codegraph/types.js').CodegraphClient;
  /** Keep stale cards when resolving by query. Exact id still returns the card. */
  includeStale?: boolean;
  /** ISO datetime historical view. */
  asOf?: string;
  filterStale?: boolean;
  judge?: FreshnessJudge | null;
  modelConfidence?: number;
}

const ID_RE = KnowledgeAssetIdPattern;

/**
 * Build a structured Context Pack for Agents (ADR-002).
 * Deterministic assembly only — no LLM summarization.
 */
export async function buildContextPack(
  store: SqliteStore,
  options: BuildContextPackOptions,
): Promise<ContextPack> {
  const bodyMax = Math.max(200, options.bodyMaxChars ?? 1200);
  const depth = Math.min(Math.max(1, options.depth ?? 1), 3);
  const neighborCap = Math.max(4, options.neighborCap ?? 24);
  const altLimit = Math.max(0, options.alternativeLimit ?? 5);

  const hints: string[] = [];
  let focusAsset: KnowledgeAsset | null = null;
  let queryEcho: string | undefined;
  const alternatives: ContextPack['alternatives'] = [];

  const id = options.id?.trim();
  const query = options.query?.trim() ?? '';

  if (id && ID_RE.test(id)) {
    focusAsset = await store.getAsset(id);
    if (!focusAsset) {
      return emptyPack(query || undefined, [`Asset not found: ${id}`]);
    }
  } else if (query && ID_RE.test(query)) {
    focusAsset = await store.getAsset(query);
    queryEcho = query;
    if (!focusAsset) {
      return emptyPack(query, [`Asset not found: ${query}`]);
    }
  } else if (query) {
    queryEcho = query;
    const hits = await runHybrid(store, {
      query,
      project: options.project,
      type: options.type,
      limit: Math.max(altLimit + 1, 6),
      includeStale: options.includeStale,
      asOf: options.asOf,
      filterStale: options.filterStale,
      judge: options.judge,
      modelConfidence: options.modelConfidence,
    });
    if (hits.length === 0) {
      return emptyPack(query, [
        '当前视图无有效知识卡 — 可传 includeStale 或 asOf，或先 capture',
      ]);
    }
    focusAsset = hits[0]!.asset;
    for (const h of hits.slice(1, altLimit + 1)) {
      alternatives.push({
        id: h.asset.id,
        title: h.asset.title,
        type: h.asset.type,
        score: h.score,
        matchedBy: h.matchedBy,
      });
    }
    if (alternatives.length > 0) {
      hints.push(
        `Also consider alternatives (${alternatives.length}); prefer focus unless title mismatch`,
      );
    }
  } else {
    return emptyPack(undefined, ['Provide id or query']);
  }

  const openedById =
    Boolean(id && ID_RE.test(id)) || Boolean(query && ID_RE.test(query));
  if (openedById) {
    const asOf = options.asOf ? parseAsOf(options.asOf) : undefined;
    const superseded = await store.listSupersededIds([focusAsset.id], asOf);
    const visible = asOf
      ? isVisibleAt(focusAsset, asOf, superseded)
      : isCurrentView(focusAsset, new Date(), superseded);
    if (!visible) {
      hints.push(
        `已失效：${focusAsset.id}「${focusAsset.title}」不在当前有效视图`,
      );
    }
  }

  const focus = toBrief(focusAsset, bodyMax);
  const codeAnchors = mergeAnchors(focusAsset);

  const ego = await buildEgoGraph(store, focusAsset.id, {
    depth,
    nodeCap: neighborCap,
  });
  const neighborIds = (ego?.nodes ?? [])
    .map((n) => n.id)
    .filter((nid) => nid !== focusAsset.id);
  const visibleNeighbors = await visibleIdSet(store, neighborIds, options);
  const neighborhood = ego
    ? {
        depth: ego.depth,
        truncated: ego.truncated,
        nodes: ego.nodes
          .filter((n) => n.id !== focusAsset.id && visibleNeighbors.has(n.id))
          .map((n) => ({
            id: n.id,
            title: n.title,
            type: n.type,
            hop: n.hop,
            project: n.project,
            hasCodeAnchors: n.hasCodeAnchors,
          })),
        links: ego.links.filter(
          (link) =>
            (link.source === focusAsset.id || visibleNeighbors.has(link.source)) &&
            (link.target === focusAsset.id || visibleNeighbors.has(link.target)),
        ),
      }
    : null;

  if (neighborhood?.truncated) {
    hints.push('Neighborhood truncated — raise neighborCap or lower depth if needed');
  }

  let problemStatus: ContextPack['problemStatus'] = null;
  if (focusAsset.type === 'problem') {
    const report = await getProblemStatus(store, focusAsset.id);
    if (!('error' in report)) {
      problemStatus = {
        problemId: report.problemId,
        title: report.title,
        status: report.status,
        summary: report.summary,
        solutions: report.solutions,
        outcomes: report.outcomes,
      };
      if (report.status === 'open') {
        hints.push('Problem is open — no solves edge yet');
      } else if (report.status === 'addressed') {
        hints.push('Problem addressed but not verified — need outcome verifies');
      }
    }
  }

  const relatedIds = await store.getRelated(focusAsset.id, 1);
  const visibleRelated = await visibleIdSet(
    store,
    relatedIds.filter((rid) => rid !== focusAsset.id).slice(0, 12),
    options,
  );
  const related: PackAssetBrief[] = [];
  for (const rid of relatedIds.slice(0, 12)) {
    if (rid === focusAsset.id || !visibleRelated.has(rid)) continue;
    const a = await store.getAsset(rid);
    if (a) related.push(toBrief(a, Math.min(bodyMax, 600)));
  }

  if (codeAnchors.length === 0 && needsAnchors(focusAsset.type)) {
    hints.push('Focus has no code anchors — dig code before relying on this card');
  }

  const anchorImpact = await resolveAnchorImpact(
    store,
    focusAsset,
    codeAnchors,
    options,
    hints,
  );

  return ContextPackSchema.parse({
    version: CONTEXT_PACK_VERSION,
    query: queryEcho,
    focus,
    alternatives,
    neighborhood,
    codeAnchors,
    anchorImpact,
    problemStatus,
    related,
    hints,
  });
}

function emptyPack(query: string | undefined, hints: string[]): ContextPack {
  return ContextPackSchema.parse({
    version: CONTEXT_PACK_VERSION,
    query,
    focus: null,
    alternatives: [],
    neighborhood: null,
    codeAnchors: [],
    anchorImpact: [],
    problemStatus: null,
    related: [],
    hints,
  });
}

async function resolveAnchorImpact(
  store: SqliteStore,
  focusAsset: KnowledgeAsset,
  codeAnchors: ContextPack['codeAnchors'],
  options: BuildContextPackOptions,
  hints: string[],
): Promise<ContextPack['anchorImpact']> {
  if (codeAnchors.length === 0 || !options.codeRoot?.trim()) {
    return [];
  }
  if (options.codegraphEnabled === false) {
    return [];
  }
  try {
    const { buildAnchorImpact } = await import('../codegraph/anchor-impact.js');
    const { createCliCodegraphClient } = await import(
      '../codegraph/cli-client.js'
    );
    const client =
      options.codegraphClient ??
      createCliCodegraphClient({
        command: options.codegraphCommand,
        timeoutMs: options.codegraphTimeoutMs,
      });
    const projectAssets = await store.queryAssets({
      project: focusAsset.project,
      limit: 100_000,
    });
    const impact = await buildAnchorImpact({
      client,
      projectPath: options.codeRoot,
      focus: focusAsset,
      anchors: codeAnchors,
      projectAssets,
      enabled: true,
      callersLimit: options.callersLimit,
      coCiteLimit: options.coCiteLimit,
    });
    if (impact.some((i) => i.codegraphAvailable === false)) {
      hints.push(
        'Codegraph unavailable — anchorImpact has co-cites only; run codegraph_explore for callers',
      );
    }
    if (impact.some((i) => i.symbolFound === false)) {
      hints.push(
        'Some anchor symbols not found in Codegraph — update ## 代码锚点 after rename',
      );
    }
    return impact;
  } catch {
    hints.push('anchorImpact enrichment failed — structure checks skipped');
    return [];
  }
}

function toBrief(asset: KnowledgeAsset, maxChars: number): PackAssetBrief {
  return {
    id: asset.id,
    title: asset.title,
    type: asset.type,
    project: asset.project,
    status: asset.status,
    confidence: asset.confidence,
    bodyExcerpt: truncate(asset.body, maxChars),
    tags: asset.tags ?? [],
    links: (asset.links ?? []).map((l) => ({ id: l.id, relation: l.relation })),
    related: asset.related ?? [],
  };
}

function truncate(s: string, n: number): string {
  const t = s.trim();
  return t.length <= n ? t : `${t.slice(0, n)}…`;
}

function mergeAnchors(asset: KnowledgeAsset) {
  const fromMeta = readCodeAnchors(asset.metadata);
  if (fromMeta.length > 0) return fromMeta;
  return extractCodeAnchors(asset.body);
}

function needsAnchors(type: string): boolean {
  return (
    type === 'architecture_design' ||
    type === 'tool_usage' ||
    type === 'code_snippet' ||
    type === 'process_spec'
  );
}

async function runHybrid(
  store: SqliteStore,
  q: SearchQuery & {
    filterStale?: boolean;
    modelConfidence?: number;
  },
) {
  const limit = q.limit ?? 10;
  const fetchLimit = Math.min(40, Math.max(limit, limit * 4));
  const [fulltext, semantic] = await Promise.all([
    fulltextSearch(store, { ...q, limit: fetchLimit }),
    semanticSearch(store, { ...q, limit: fetchLimit }),
  ]);
  const seedIds = fulltext.slice(0, 3).map((r) => r.asset.id);
  const graph = await graphNeighborhoodSearch(store, seedIds, 1);
  const fused = hybridSearch({ fulltext, semantic, graph })
    .map((r) => {
      if (r.asset.source.terminal === 'manual') {
        return { ...r, score: r.score * 1.35 };
      }
      if (r.asset.source.rawPath.startsWith('sessions/')) {
        return { ...r, score: r.score * 0.55 };
      }
      return r;
    })
    .sort((a, b) => b.score - a.score);
  return omitPendingMineDrafts(
    await applyReadFreshness(store, fused, {
      asOf: q.asOf,
      includeStale: q.includeStale,
      filterStale: q.filterStale,
      judge: q.judge,
      modelConfidence: q.modelConfidence,
    }),
    q.status,
  ).slice(0, limit);
}

async function visibleIdSet(
  store: SqliteStore,
  ids: string[],
  options: BuildContextPackOptions,
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const bypassFreshness =
    (options.includeStale && !options.asOf) ||
    (options.filterStale === false && !options.asOf);
  const asOf = options.asOf ? parseAsOf(options.asOf) : undefined;
  const now = new Date();
  const superseded = bypassFreshness
    ? new Set<string>()
    : await store.listSupersededIds(ids, asOf);
  const kept = new Set<string>();
  for (const id of ids) {
    const asset = await store.getAsset(id);
    if (!asset) continue;
    if (isPendingMineDraft(asset)) continue;
    if (bypassFreshness) {
      kept.add(id);
      continue;
    }
    const visible = asOf
      ? isVisibleAt(asset, asOf, superseded)
      : isCurrentView(asset, now, superseded);
    if (visible) kept.add(id);
  }
  return kept;
}
