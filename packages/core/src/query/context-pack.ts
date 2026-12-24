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
import { getProblemStatus } from './problem-status.js';
import type { SearchQuery } from './types.js';
import { retrieve, type ChannelWeights } from './retrieve.js';
import { routeScenario } from './scenario-router.js';
import { buildFacets } from './facets.js';
import {
  anchorChannel,
  expandSymbolsWithCallers,
  filterByApplicability,
  normalizeCodeContext,
} from './code-context.js';
import type { Embedder } from '../embedding/types.js';
import { isPendingMineDraft } from '../experience/auto-review.js';
import { isCurrentView, isVisibleAt, parseAsOf } from '../lifecycle/freshness.js';
import { loadFeatureTreeTextFromPath } from '../bootstrap/feature-tree-sync.js';
import { enforcePackBudget } from './pack-budget.js';
import {
  extractCanonicalFields,
  extractLeadSummary,
  LEAD_SUMMARY_MAX_CHARS,
} from '../experience/pattern-contract.js';
import { splitSections } from '../text/sections.js';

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
  /** Repo-relative files the task touches; seeds the anchor channel. */
  files?: string[];
  /** Symbols the task touches. */
  symbols?: string[];
  /** Unified diff; touched paths are added to `files`. */
  diff?: string;
  /** Dense recall model. `null` disables it; omit for the offline default. */
  embedder?: Embedder | null;
  /** RRF channel weight overrides (eval / LTR). */
  weights?: Partial<ChannelWeights>;
  /** Extra FTS terms (synonyms). */
  extraTerms?: string[];
  /** Extra multiplicative priors (applied-rate, …). */
  priors?: Array<(asset: KnowledgeAsset) => number>;
  /** Card ids already injected this session; dropped before focus selection. */
  excludeIds?: string[];
  /** Hints prepended by the caller (e.g. vector coverage). */
  extraHints?: string[];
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

  const hints: string[] = [...(options.extraHints ?? [])];
  let focusAsset: KnowledgeAsset | null = null;
  let queryEcho: string | undefined;
  const alternatives: ContextPack['alternatives'] = [];
  let facetHits: Awaited<ReturnType<typeof retrieve>>['hits'] = [];
  let codeContext: { files: string[]; symbols: string[] } | undefined;
  let packMode: 'id' | 'query' | 'empty' = 'empty';
  let focusMatchedBy: string[] | undefined;
  let retrieveChannels: Record<string, number> | undefined;

  const id = options.id?.trim();
  const query = options.query?.trim() ?? '';

  if (id && ID_RE.test(id)) {
    focusAsset = await store.getAsset(id);
    packMode = 'id';
    focusMatchedBy = ['id'];
    retrieveChannels = { id: 1 };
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
    packMode = 'id';
    focusMatchedBy = ['id'];
    retrieveChannels = { id: 1 };
    if (!focusAsset) {
      return await emptyPack(query, [`Asset not found: ${query}`], {
        maxChars: options.maxChars,
        detail,
        project: options.project,
        featureTreePath: options.featureTreePath,
      });
    }
  } else if (
    query ||
    (options.files?.length ?? 0) > 0 ||
    (options.symbols?.length ?? 0) > 0 ||
    Boolean(options.diff?.trim())
  ) {
    const code = normalizeCodeContext({
      files: options.files,
      symbols: options.symbols,
      diff: options.diff,
    });
    let client = options.codegraphClient;
    if (!client && options.codeRoot && options.codegraphEnabled !== false && code.symbols.length > 0) {
      const { createCliCodegraphClient } = await import('../codegraph/cli-client.js');
      client = createCliCodegraphClient({
        command: options.codegraphCommand,
        timeoutMs: options.codegraphTimeoutMs,
      });
    }
    const expanded = await expandSymbolsWithCallers(code, client, options.codeRoot);
    if (expanded.hint) hints.push(expanded.hint);
    codeContext = expanded.ctx;
    if (!query) {
      queryEcho = [...codeContext.symbols, ...codeContext.files.map((f) => f.split('/').pop() ?? f)]
        .filter(Boolean)
        .join(' ');
    } else {
      queryEcho = query;
    }
    const retrieved = await retrieve(store, {
      query: queryEcho || query,
      project: options.project,
      type: options.type,
      limit: Math.max(altLimit + 1, 16),
      includeStale: options.includeStale,
      asOf: options.asOf,
      filterStale: options.filterStale,
      judge: options.judge,
      modelConfidence: options.modelConfidence,
      embedder: options.embedder,
      weights: options.weights,
      extraTerms: options.extraTerms,
      priors: options.priors,
      excludeIds: options.excludeIds,
      files: codeContext.files,
      extraChannels:
        codeContext.files.length + codeContext.symbols.length > 0
          ? [anchorChannel(codeContext)]
          : undefined,
    });
    hints.push(...retrieved.hints);
    packMode = 'query';
    retrieveChannels = retrieved.channels as Record<string, number>;
    const applicable = filterByApplicability(retrieved.hits, codeContext.files);
    if (applicable.dropped > 0) {
      hints.push(`applicability_filtered:${applicable.dropped}`);
    }
    const hits = applicable.hits;
    if (hits.length === 0) {
      return await emptyPack(
        queryEcho,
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
    focusMatchedBy = hits[0]!.matchedBy;
    facetHits = hits;
    for (const h of hits.slice(1, altLimit + 1)) {
      alternatives.push({
        id: h.asset.id,
        title: h.asset.title,
        type: h.asset.type,
        score: h.score,
        matchedBy: h.matchedBy,
        ...(detail === 'brief' ? { summary: summarizeAsset(h.asset) } : {}),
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
  const relatedAssets = await store.getAssets([...visibleRelated]);
  for (const rid of relatedIds.slice(0, 12)) {
    if (rid === focusAsset.id || !visibleRelated.has(rid)) continue;
    const a = relatedAssets.get(rid);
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
    for (const r of related) {
      r.bodyExcerpt = '';
      r.tags = [];
      r.links = [];
      r.related = [];
    }
    hints.push('detail_brief_omitted_anchor_impact');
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
      ? [
          focusAsset.id,
          ...related.slice(0, 2).map((r) => r.id),
        ].map((rid) => `kmind pack --id ${rid} --detail full`)
      : undefined;

  const anchorImpact =
    detail === 'brief'
      ? []
      : await resolveAnchorImpact(
          store,
          focusAsset,
          codeAnchors,
          options,
          hints,
        );

  const route = queryEcho ? routeScenario(queryEcho) : null;
  const facets =
    route && facetHits.length > 0 && !options.type
      ? await buildFacets(store, facetHits, {
          types: route.types,
          focusId: focusAsset.id,
          query: queryEcho ?? '',
          includeSections: detail !== 'brief',
        })
      : [];
  if (queryEcho && detail !== 'brief') {
    const focusSections = await store.chunkMatches(queryEcho, {
      limit: 2,
      assetIds: [focusAsset.id],
    });
    if (focusSections.length > 0) {
      focus.matchedSections = focusSections.map((s) => ({
        heading: s.heading,
        excerpt: s.text.replace(/\s+/g, ' ').trim().slice(0, 220),
      }));
    }
  }
  if (detail === 'standard') {
    focus.bodyExcerpt = assembleStandardExcerpt(
      focusAsset,
      bodyMax,
      focus.matchedSections,
    );
  }
  if (route) hints.push(`intent:${route.intent}`);

  const pack = enforcePackBudget(
    ContextPackSchema.parse({
      version: CONTEXT_PACK_VERSION,
      detail,
      ...(nextQueries && nextQueries.length > 0 ? { nextQueries } : {}),
      query: queryEcho,
      ...(route ? { intent: route.intent } : {}),
      ...(codeContext && (codeContext.files.length > 0 || codeContext.symbols.length > 0)
        ? { codeContext }
        : {}),
      ...(facets.length > 0 ? { facets } : {}),
      focus,
      alternatives,
      neighborhood,
      codeAnchors,
      anchorImpact,
      problemStatus,
      related,
      hints,
      trace: {
        mode: packMode,
        ...(focusMatchedBy?.length ? { focusMatchedBy } : {}),
        ...(retrieveChannels && Object.keys(retrieveChannels).length > 0
          ? { channels: retrieveChannels }
          : {}),
      },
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
  const byId = await store.getAssets([...ids]);
  for (const id of ids) {
    const a = byId.get(id);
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
  const fields = extractCanonicalFields(asset.body, asset.type);
  const scenario =
    (typeof asset.metadata?.scenario === 'string' &&
      asset.metadata.scenario.trim()) ||
    fields.scenario;
  const boundary =
    (typeof asset.metadata?.boundary === 'string' &&
      asset.metadata.boundary.trim()) ||
    fields.boundary;
  const verification = fields.verification;
  return {
    id: asset.id,
    title: asset.title,
    type: asset.type,
    project: asset.project,
    status: asset.status,
    confidence: asset.confidence,
    bodyExcerpt: truncate(asset.body, maxChars),
    ...(include.includeSummary ? { summary: summarizeAsset(asset) } : {}),
    ...(include.includeSummary && scenario
      ? { scenario: truncate(scenario, 500) }
      : {}),
    ...(include.includeSummary && boundary
      ? { boundary: truncate(boundary, 1000) }
      : {}),
    ...(include.includeSummary && verification
      ? { verification: truncate(verification, 500) }
      : {}),
    ...(parsedApplicability?.success
      ? { applicability: parsedApplicability.data }
      : {}),
    tags: asset.tags ?? [],
    links: (asset.links ?? []).map((l) => ({ id: l.id, relation: l.relation })),
    related: asset.related ?? [],
  };
}

/** Prefer metadata/lead conclusion, then first-section fallback, capped 160. */
function summarizeAsset(asset: KnowledgeAsset): string {
  const meta =
    typeof asset.metadata?.summary === 'string'
      ? asset.metadata.summary.trim()
      : '';
  const lead = extractLeadSummary(asset.body);
  const fallback = asset.body
    .split('\n')
    .filter((line) => !/^#{1,6}\s/.test(line.trim()))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  const base = meta || lead || fallback;
  return base.length <= LEAD_SUMMARY_MAX_CHARS
    ? base
    : `${base.slice(0, LEAD_SUMMARY_MAX_CHARS)}…`;
}

const STANDARD_HEADING_ORDER = [
  '适用场景',
  '适用边界',
  '实现方式',
  '正确做法',
  '现象',
  '根因',
  '验证方式',
  '定义',
  '症状',
  '结果',
  '事件概述',
];

/** Assemble a standard excerpt from stable sections instead of a head截断. */
function assembleStandardExcerpt(
  asset: KnowledgeAsset,
  maxChars: number,
  matched?: Array<{ heading: string; excerpt: string }>,
): string {
  const sections = splitSections(asset.body);
  if (sections.length < 2) return truncate(asset.body, maxChars);
  const used = new Set<string>();
  const parts: string[] = [];
  const lead = extractLeadSummary(asset.body);
  if (lead) parts.push(lead);

  const pushSection = (heading: string, text: string): void => {
    const key = heading.trim();
    if (!key || used.has(key) || !text.trim()) return;
    used.add(key);
    parts.push(`## ${key}\n${text.trim()}`);
  };

  for (const heading of STANDARD_HEADING_ORDER) {
    const hit = sections.find((s) => s.heading === heading);
    if (hit) pushSection(hit.heading, hit.text);
  }
  for (const section of matched ?? []) {
    const hit = sections.find((s) => s.heading === section.heading);
    pushSection(section.heading, hit?.text ?? section.excerpt);
  }
  const assembled = parts.join('\n\n').trim();
  return assembled ? truncate(assembled, maxChars) : truncate(asset.body, maxChars);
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
  const byId = await store.getAssets(ids);
  for (const id of ids) {
    const asset = byId.get(id);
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
