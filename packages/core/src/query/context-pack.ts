import { createHash } from 'node:crypto';
import {
  ApplicabilitySchema,
  ContextPackSchema,
  CONTEXT_PACK_VERSION,
  KnowledgeAssetIdPattern,
  type ContextPack,
  type KnowledgeAsset,
  type PackAssetBrief,
  type PackNextAction,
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
import { scenarioMatchBoost } from '../experience/pattern-contract.js';
import { isCurrentView, isVisibleAt, parseAsOf } from '../lifecycle/freshness.js';
import { loadFeatureTreeTextFromPath } from '../bootstrap/feature-tree-sync.js';
import { enforcePackBudget } from './pack-budget.js';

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
  /** Total serialized pack char budget (M5; default by detail tier). */
  maxChars?: number;
  /** Progressive disclosure tier (default standard). */
  detail?: 'brief' | 'standard' | 'full';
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
  /** When false, engine.pack skips appendSearchQueryLog (scoped parent logs once). */
  auditLog?: boolean;
  /**
   * Absolute path to the project FEATURE_TREE.md (engine passes it).
   * Used by empty-pack `feature_tree_gap` rescue guidance (P0-4).
   */
  featureTreePath?: string;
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
  const detail: 'brief' | 'standard' | 'full' =
    options.detail === 'brief' || options.detail === 'full'
      ? options.detail
      : 'standard';
  const bodyMax =
    detail === 'full'
      ? Math.max(8000, options.bodyMaxChars ?? 1200)
      : Math.max(200, options.bodyMaxChars ?? 1200);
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
      return await emptyPack(query || undefined, [`Asset not found: ${id}`], {
        maxChars: options.maxChars,
        detail,
        project: options.project,
        featureTreePath: options.featureTreePath,
      });
    }
  } else if (query && ID_RE.test(query)) {
    focusAsset = await store.getAsset(query);
    queryEcho = query;
    if (!focusAsset) {
      return await emptyPack(query, [`Asset not found: ${query}`], {
        maxChars: options.maxChars,
        detail,
        project: options.project,
        featureTreePath: options.featureTreePath,
      });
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
      return await emptyPack(
        query,
        ['当前视图无有效知识卡 — 可传 includeStale 或 asOf，或先 capture'],
        {
          maxChars: options.maxChars,
          detail,
          project: options.project,
          featureTreePath: options.featureTreePath,
        },
      );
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
    return await emptyPack(undefined, ['Provide id or query'], {
      maxChars: options.maxChars,
      detail,
      project: options.project,
      featureTreePath: options.featureTreePath,
    });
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

  const focus = toBrief(focusAsset, bodyMax, {
    includeSummary: true,
    includeApplicability: true,
  });
  const codeAnchors = mergeAnchors(focusAsset);

  const ego = await buildEgoGraph(store, focusAsset.id, {
    depth,
    nodeCap: neighborCap,
  });
  const neighborIds = (ego?.nodes ?? [])
    .map((n) => n.id)
    .filter((nid) => nid !== focusAsset.id);
  const visibleNeighbors = await visibleIdSet(store, neighborIds, options);
  const neighborhood =
    detail === 'brief'
      ? null
      : ego
        ? {
            depth: ego.depth,
            truncated: ego.truncated,
            nodes: ego.nodes
              .filter(
                (n) => n.id !== focusAsset.id && visibleNeighbors.has(n.id),
              )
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
                (link.source === focusAsset.id ||
                  visibleNeighbors.has(link.source)) &&
                (link.target === focusAsset.id ||
                  visibleNeighbors.has(link.target)),
            ),
          }
        : null;

  if (detail === 'brief') {
    hints.push('detail_brief_omitted_neighborhood');
  } else if (neighborhood?.truncated) {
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
    if (a)
      related.push(
        toBrief(a, Math.min(bodyMax, 600), {
          includeSummary: detail === 'full',
          includeApplicability: false,
        }),
      );
  }
  if (detail === 'brief') {
    focus.bodyExcerpt = '';
    for (const r of related) r.bodyExcerpt = '';
  }

  if (codeAnchors.length === 0 && needsAnchors(focusAsset.type)) {
    hints.push('Focus has no code anchors — dig code before relying on this card');
  }

  const staleCited = await collectStaleCitations(
    store,
    focusAsset,
    related,
    options,
  );
  if (staleCited.length > 0) focus.citesStale = staleCited;
  for (const sid of staleCited) {
    hints.push(`cites_stale:${sid}`);
  }

  const nextQueries: string[] | undefined =
    detail === 'brief'
      ? (related.length > 0
          ? related.slice(0, 2).map((r) => r.id)
          : [focusAsset.id]
        ).map((rid) => `kmind pack --id ${rid} --detail full`)
      : undefined;

  const anchorImpact = await resolveAnchorImpact(
    store,
    focusAsset,
    codeAnchors,
    options,
    hints,
  );

  const pack = enforcePackBudget(
    ContextPackSchema.parse({
      version: CONTEXT_PACK_VERSION,
      detail,
      ...(nextQueries && nextQueries.length > 0 ? { nextQueries } : {}),
      query: queryEcho,
      focus,
      alternatives,
      neighborhood,
      codeAnchors,
      anchorImpact,
      problemStatus,
      related,
      hints,
    }),
    { maxChars: options.maxChars, detail },
  );
  const digest = await featureTreeDigest(pack, options.featureTreePath);
  return {
    ...pack,
    fingerprint: packFingerprint(pack, options.project),
    ...(digest ? { featureTreeDigest: digest } : {}),
  };
}

/**
 * P1-7 Agent table of contents: when the focused card appears in a
 * FEATURE_TREE dig row, attach that row (≤500 chars) so the Agent sees
 * where this knowledge sits in the feature map without reading the tree.
 */
async function featureTreeDigest(
  pack: ContextPack,
  featureTreePath: string | undefined,
): Promise<string | undefined> {
  if (!pack.focus || !featureTreePath) return undefined;
  try {
    const tree = await loadFeatureTreeTextFromPath(featureTreePath);
    if (!tree) return undefined;
    const row = tree
      .split('\n')
      .find((l) => l.includes('|') && l.includes(pack.focus!.id));
    if (!row) return undefined;
    return row.trim().slice(0, 500);
  } catch {
    return undefined;
  }
}

/**
 * P1-5 session dedup key: stable hash of what this pack actually shows.
 * A repeat pack with the same fingerprint means the Agent would re-inject
 * the same knowledge — the MCP layer turns that into an `alreadyRecalled`
 * hint instead of a second full payload.
 */
function packFingerprint(
  pack: ContextPack,
  project: string | undefined,
): string | undefined {
  if (!pack.focus) return undefined;
  const altIds = pack.alternatives.map((a) => a.id).join(',');
  return createHash('sha256')
    .update(`${project ?? ''}|${pack.query ?? ''}|${pack.focus.id}|${altIds}`)
    .digest('hex')
    .slice(0, 16);
}

async function emptyPack(
  query: string | undefined,
  hints: string[],
  options: {
    maxChars?: number;
    detail?: 'brief' | 'standard' | 'full';
    project?: string;
    featureTreePath?: string;
  } = {},
): Promise<ContextPack> {
  const nextActions = await buildEmptyNextActions(query, options);
  return enforcePackBudget(
    ContextPackSchema.parse({
      version: CONTEXT_PACK_VERSION,
      ...(options.detail ? { detail: options.detail } : {}),
      ...(nextActions.length > 0 ? { nextActions } : {}),
      query,
      focus: null,
      alternatives: [],
      neighborhood: null,
      codeAnchors: [],
      anchorImpact: [],
      problemStatus: null,
      related: [],
      hints,
    }),
    options,
  );
}

/**
 * P0-4 empty-hand rescue: never return a bare miss. Tell the Agent the
 * cheapest next step (broaden / personal vault / tree gap / capture chance).
 */
async function buildEmptyNextActions(
  query: string | undefined,
  options: { project?: string; featureTreePath?: string },
): Promise<PackNextAction[]> {
  const actions: PackNextAction[] = [];
  const tokens = (query ?? '')
    .toLowerCase()
    .split(/[\s,，、/|]+/)
    .filter((t) => t.length >= 2)
    .slice(0, 4);

  if (tokens.length >= 2) {
    const sub1 = tokens.slice(0, 2).join(' ');
    const sub2 = tokens.slice(-2).join(' ');
    actions.push({
      kind: 'broaden',
      detail: `换更宽的场景词重试：kmind pack "${sub1}" 或 kmind pack "${sub2}"（可加 --type pitfall / --type problem_solution）`,
    });
  } else if (tokens.length === 1) {
    actions.push({
      kind: 'broaden',
      detail: `换更宽的场景词重试：kmind pack "${tokens[0]}"（可加 --type pitfall / --type problem_solution）`,
    });
  }

  if (options.project) {
    actions.push({
      kind: 'scope_personal',
      detail: `项目库无命中；试试个人经验模式库：kmind pack "${query ?? ''}" --project personal`,
    });
  }

  if (options.featureTreePath && tokens.length > 0) {
    try {
      const tree = await loadFeatureTreeTextFromPath(options.featureTreePath);
      const hit = tree
        .split('\n')
        .find((line) =>
          tokens.some((t) => line.toLowerCase().includes(t)),
        );
      if (hit) {
        actions.push({
          kind: 'feature_tree_gap',
          detail: `功能树有相关行「${hit.trim().slice(0, 80)}」但无命中知识卡 — 该主题知识缺失，深挖后请 capture`,
        });
      }
    } catch {
      /* no feature tree — skip */
    }
  }

  actions.push({
    kind: 'capture_opportunity',
    detail: '若本次任务最终得出结论/方案，值得 kmind_capture 沉淀，下次一跳可召回',
  });
  return actions;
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

async function collectStaleCitations(
  store: SqliteStore,
  focus: KnowledgeAsset,
  related: PackAssetBrief[],
  options: BuildContextPackOptions,
): Promise<string[]> {
  const ids = new Set<string>();
  const add = (id?: string) => {
    if (id && id !== focus.id) ids.add(id);
  };
  for (const l of focus.links ?? []) add(l.id);
  for (const r of focus.related ?? []) add(r);
  for (const b of related) {
    for (const l of b.links ?? []) add(l.id);
    for (const r of b.related ?? []) add(r);
  }
  if (ids.size === 0) return [];
  const asOf = options.asOf ? parseAsOf(options.asOf) : undefined;
  const superseded = await store.listSupersededIds([...ids], asOf);
  const nowMs = Date.now();
  const stale: string[] = [];
  for (const id of ids) {
    const a = await store.getAsset(id);
    if (!a) continue;
    const expired = a.expiresAt ? Date.parse(a.expiresAt) < nowMs : false;
    const isStale =
      a.status === 'deprecated' ||
      Boolean(a.metadata?.supersededBy) ||
      superseded.has(id) ||
      expired;
    if (isStale) stale.push(id);
  }
  return stale.sort();
}

function toBrief(
  asset: KnowledgeAsset,
  maxChars: number,
  include: { includeSummary?: boolean; includeApplicability?: boolean } = {},
): PackAssetBrief {
  const parsedApplicability = include.includeApplicability
    ? ApplicabilitySchema.safeParse(asset.metadata?.applicability)
    : null;
  return {
    id: asset.id,
    title: asset.title,
    type: asset.type,
    project: asset.project,
    status: asset.status,
    confidence: asset.confidence,
    bodyExcerpt: truncate(asset.body, maxChars),
    ...(include.includeSummary ? { summary: summarizeBody(asset.body) } : {}),
    ...(parsedApplicability?.success
      ? { applicability: parsedApplicability.data }
      : {}),
    tags: asset.tags ?? [],
    links: (asset.links ?? []).map((l) => ({ id: l.id, relation: l.relation })),
    related: asset.related ?? [],
  };
}

/** First-section summary (before first `##`), capped 160 chars. */
function summarizeBody(body: string): string {
  const text = body.trim();
  const idx = text.search(/^##\s/m);
  const head = (idx >= 0 ? text.slice(0, idx) : text).trim();
  const stripped = head
    .split('\n')
    .filter((line) => !/^#{1,6}\s/.test(line.trim()))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  const fallback = text
    .split('\n')
    .filter((line) => !/^#{1,6}\s/.test(line.trim()))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  const base = stripped || fallback;
  return base.length <= 160 ? base : `${base.slice(0, 160)}…`;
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
      let score = r.score;
      if (r.asset.source.terminal === 'manual') {
        score *= 1.35;
      }
      if (r.asset.source.rawPath.startsWith('sessions/')) {
        score *= 0.55;
      }
      // Prefer scenario-indexed personal patterns when query matches 适用场景.
      if (q.query) {
        score *= scenarioMatchBoost(q.query, r.asset);
      }
      return { ...r, score };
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
