import path from 'node:path';
import { promises as fs } from 'node:fs';
import {
  createQueryEngine,
  runHealthCheck,
  buildEgoGraph,
  buildGlobalGraph,
  buildFusedGlobalGraph,
  createVault,
  filterEgoHealthIssues,
  assessCoverageWithProtocol,
  loadTaxonomy,
  listExperienceCandidates,
  buildExperienceDigest,
  loadExperienceDigest,
  approveExperienceCandidate,
  rejectExperienceCandidate,
  mergeExperienceCandidate,
  loadIngestState,
  loadScheduleState,
  listPlatforms,
  doctorPlatform,
  summarizeSearchQueryLogs,
  listSearchQueryLogs,
  getSearchQueryLog,
  resolvePersonalVaultRoot,
  OntologyRegistry,
  OntologyEvolver,
  loadOntology,
  createAssetTypeRegistry,
  EGO_DEFAULT_DEPTH,
  EGO_DEFAULT_NODE_CAP,
  GLOBAL_DEFAULT_NODE_CAP,
  GLOBAL_MAX_NODE_CAP,
  SqliteStore,
  type Vault,
  type HealthIssue,
  type HealthReport,
} from '@kmind/core';
import {
  KnowledgeTypeIdSchema,
  PERSONAL_EXPERIENCE_PROJECT,
  type KnowledgeType,
} from '@kmind/shared';

export interface UiApiContext {
  vault: Vault;
  store: SqliteStore;
}

const HEALTH_CACHE_TTL_MS = 15_000;

interface HealthCacheEntry {
  report: HealthReport;
  expiresAt: number;
  vaultRoot: string;
}

let healthCache: HealthCacheEntry | null = null;

/**
 * Clear the in-process health report cache (tests / forced refresh).
 */
export function clearUiHealthCache(): void {
  healthCache = null;
}

/**
 * Dispatch UI API request. Mostly read-only; personal experience review allows POST.
 */
export async function handleUiApi(
  ctx: UiApiContext,
  method: string,
  pathname: string,
  searchParams: URLSearchParams,
  body: unknown = undefined,
): Promise<{ status: number; body: unknown }> {
  if (method === 'POST' && pathname === '/api/experience/review') {
    return handleExperienceReviewPost(ctx, body);
  }

  if (method !== 'GET') {
    return { status: 405, body: { error: 'Method not allowed' } };
  }

  const engine = createQueryEngine(ctx.vault, ctx.store);

  if (pathname === '/api/experience/taxonomy') {
    return { status: 200, body: await loadTaxonomy(ctx.vault) };
  }

  if (pathname === '/api/experience/candidates') {
    const statusRaw = searchParams.get('status')?.trim();
    const status =
      statusRaw === 'open' ||
      statusRaw === 'approved' ||
      statusRaw === 'rejected' ||
      statusRaw === 'merged'
        ? statusRaw
        : 'open';
    const candidates = await listExperienceCandidates(ctx.vault, { status });
    return { status: 200, body: { count: candidates.length, candidates } };
  }

  if (pathname === '/api/experience/digest') {
    const date = searchParams.get('date')?.trim();
    if (date) {
      const loaded = await loadExperienceDigest(ctx.vault, date);
      if (!loaded) return { status: 404, body: { error: 'Digest not found' } };
      return { status: 200, body: loaded };
    }
    const digest = await buildExperienceDigest(ctx.vault, ctx.store);
    return { status: 200, body: digest };
  }

  if (pathname === '/api/experience/assets') {
    const language = searchParams.get('language')?.trim() || undefined;
    const industry = searchParams.get('industry')?.trim() || undefined;
    const limit = clampInt(searchParams.get('limit'), 50, 1, 200);
    const assets = await ctx.store.queryAssets({
      project: PERSONAL_EXPERIENCE_PROJECT,
      language,
      industry,
      limit,
    });
    return {
      status: 200,
      body: {
        results: assets.map((a) => ({
          id: a.id,
          title: a.title,
          type: a.type,
          language: a.metadata?.language,
          industry: a.metadata?.industry,
          status: a.status,
          timestamp: a.timestamp,
        })),
      },
    };
  }

  if (pathname === '/api/status') {
    return { status: 200, body: await engine.status() };
  }

  if (pathname === '/api/assets') {
    const limit = clampInt(searchParams.get('limit'), 30, 1, 100);
    const assets = await ctx.store.queryAssets({ limit });
    return {
      status: 200,
      body: {
        results: assets.map((a) => ({
          id: a.id,
          title: a.title,
          type: a.type,
          project: a.project,
          status: a.status,
          timestamp: a.timestamp,
        })),
      },
    };
  }

  if (pathname === '/api/health') {
    const report = await cachedHealthCheck(ctx);
    const ruleFilter = searchParams.get('rule')?.trim() || undefined;
    const severityFilter = searchParams.get('severity')?.trim() || undefined;
    let issues = report.issues;
    if (ruleFilter) {
      issues = issues.filter((i) => i.rule === ruleFilter);
    }
    if (severityFilter) {
      issues = issues.filter((i) => i.severity === severityFilter);
    }
    const byRule: Record<string, number> = {};
    for (const issue of issues) {
      byRule[issue.rule] = (byRule[issue.rule] ?? 0) + 1;
    }
    return {
      status: 200,
      body: {
        checkedAt: report.checkedAt,
        issueCount: issues.length,
        totalIssueCount: report.issues.length,
        byRule,
        issues,
      },
    };
  }

  if (pathname === '/api/graph') {
    const nodeCap = clampInt(
      searchParams.get('cap'),
      GLOBAL_DEFAULT_NODE_CAP,
      1,
      GLOBAL_MAX_NODE_CAP,
    );
    const project = searchParams.get('project')?.trim() || undefined;
    const types = parseTypes(searchParams.get('type'));
    const typeFilter = types.length ? types : undefined;
    const scopeRaw = searchParams.get('scope')?.trim();
    const scope =
      scopeRaw === 'personal' || scopeRaw === 'fusion' ? scopeRaw : 'project';

    if (scope === 'fusion') {
      const report = await cachedHealthCheck(ctx);
      const projectSource = {
        store: ctx.store,
        healthIssues: report.issues,
      };
      const fused = await withPersonalVault(searchParams, async (pv, ps) => {
        const pr = await runHealthCheck(pv, ps).catch(() => null);
        return buildFusedGlobalGraph(
          {
            project: projectSource,
            personal: { store: ps, healthIssues: pr?.issues },
          },
          { project, types: typeFilter, nodeCap },
        );
      });
      const graph =
        fused ??
        (await buildFusedGlobalGraph(
          { project: projectSource },
          { project, types: typeFilter, nodeCap },
        ));
      return { status: 200, body: graph };
    }

    if (scope === 'personal') {
      const personal = await withPersonalVault(searchParams, async (pv, ps) => {
        const pr = await runHealthCheck(pv, ps).catch(() => null);
        const g = await buildGlobalGraph(ps, {
          project,
          types: typeFilter,
          nodeCap,
          healthIssues: pr?.issues,
        });
        return {
          ...g,
          scope: 'personal',
          nodes: g.nodes.map((n) => ({ ...n, vault: 'personal' as const })),
        };
      });
      if (personal) return { status: 200, body: personal };
      const report = await cachedHealthCheck(ctx);
      const g = await buildGlobalGraph(ctx.store, {
        project,
        types: typeFilter,
        nodeCap,
        healthIssues: report.issues,
      });
      return {
        status: 200,
        body: {
          ...g,
          scope: 'project',
          degradedTo: 'project',
          hint: 'personal_unavailable',
          nodes: g.nodes.map((n) => ({ ...n, vault: 'project' as const })),
        },
      };
    }

    const report = await cachedHealthCheck(ctx);
    const graph = await buildGlobalGraph(ctx.store, {
      project,
      types: typeFilter,
      nodeCap,
      healthIssues: report.issues,
    });
    return {
      status: 200,
      body: {
        ...graph,
        scope: 'project',
        nodes: graph.nodes.map((n) => ({ ...n, vault: 'project' as const })),
      },
    };
  }

  if (pathname === '/api/search-queries') {
    return {
      status: 200,
      body: await listUiSearchQueries(ctx, searchParams),
    };
  }

  const queryLogMatch = /^\/api\/search-queries\/([^/]+)$/.exec(pathname);
  if (queryLogMatch) {
    const id = decodeURIComponent(queryLogMatch[1] ?? '');
    const found = await getUiSearchQuery(ctx, id, searchParams);
    if (!found) return { status: 404, body: { error: 'Query log not found' } };
    return { status: 200, body: found };
  }

  if (pathname === '/api/search') {
    const q = searchParams.get('q')?.trim() ?? '';
    if (!q) {
      return { status: 400, body: { error: 'Missing q' } };
    }
    const limit = clampInt(searchParams.get('limit'), 20, 1, 50);
    const results = await engine.search({ query: q, limit, source: 'ui' });
    return {
      status: 200,
      body: {
        query: q,
        results: results.map((r) => ({
          id: r.asset.id,
          title: r.asset.title,
          type: r.asset.type,
          project: r.asset.project,
          score: r.score,
          matchedBy: r.matchedBy,
        })),
      },
    };
  }

  if (pathname === '/api/coverage') {
    const project = searchParams.get('project')?.trim() ?? '';
    if (!project || project === 'global') {
      return {
        status: 400,
        body: {
          error: 'project_required',
          suggestion: 'Pass ?project=… (not global)',
        },
      };
    }
    const topic = searchParams.get('topic')?.trim() || undefined;
    const hubId = searchParams.get('hubId')?.trim() || undefined;
    const report = await assessCoverageWithProtocol(ctx.vault, ctx.store, {
      project,
      topic,
      hubId,
    });
    return {
      status: 200,
      body: {
        complete: report.complete,
        claimCompleteAllowed: report.claimCompleteAllowed,
        summary: report.summary,
        nextActions: report.nextActions.slice(0, 8),
        issueCount: report.issues.length,
        hubs: report.hubs.slice(0, 8),
        shallow: report.shallow.slice(0, 8),
        duplicateOverviews: report.duplicateOverviews,
        topic: report.topic,
        project: report.project,
        protocolViolation: report.protocolViolation,
        recentRecall: report.recentRecall,
        issues: report.issues.slice(0, 20),
      },
    };
  }

  const assetMatch = /^\/api\/assets\/([^/]+)$/.exec(pathname);
  if (assetMatch) {
    const id = decodeURIComponent(assetMatch[1] ?? '');
    const vaultParam = searchParams.get('vault')?.trim();
    const scopeParam = searchParams.get('scope')?.trim();
    const wantPersonal =
      vaultParam === 'personal' || scopeParam === 'personal';
    if (wantPersonal) {
      const personalAsset = await withPersonalVault(
        searchParams,
        (_pv, ps) => ps.getAsset(id),
      );
      if (!personalAsset) {
        return { status: 404, body: { error: 'Asset not found' } };
      }
      return { status: 200, body: personalAsset };
    }
    const asset = await engine.getById(id);
    if (asset) return { status: 200, body: asset };
    if (scopeParam === 'fusion') {
      const personalAsset = await withPersonalVault(
        searchParams,
        (_pv, ps) => ps.getAsset(id),
      );
      if (personalAsset) return { status: 200, body: personalAsset };
    }
    return { status: 404, body: { error: 'Asset not found' } };
  }

  if (pathname === '/api/plugins') {
    return { status: 200, body: await buildPluginsReport() };
  }

  if (pathname === '/api/ingest') {
    return { status: 200, body: await buildIngestReport(ctx) };
  }

  if (pathname === '/api/stats') {
    return { status: 200, body: await buildStatsReport(ctx, searchParams) };
  }

  const egoHealthMatch = /^\/api\/ego\/([^/]+)\/health$/.exec(pathname);
  if (egoHealthMatch) {
    const id = decodeURIComponent(egoHealthMatch[1] ?? '');
    const depth = clampInt(
      searchParams.get('depth'),
      EGO_DEFAULT_DEPTH,
      1,
      5,
    );
    const nodeCap = clampInt(
      searchParams.get('cap'),
      EGO_DEFAULT_NODE_CAP,
      1,
      500,
    );
    const vaultParam = searchParams.get('vault')?.trim();
    const scopeParam = searchParams.get('scope')?.trim();
    const wantPersonal =
      vaultParam === 'personal' || scopeParam === 'personal';
    const personalHealth = async (
      pv: Vault,
      ps: SqliteStore,
    ): Promise<{
      focusId: string;
      issues: HealthIssue[];
      byRule: Record<string, number>;
    } | null> => {
      const pr = await runHealthCheck(pv, ps);
      const ego = await buildEgoGraph(ps, id, {
        depth,
        nodeCap,
        healthIssues: pr.issues,
      });
      if (!ego) return null;
      const nodeIds = new Set(ego.nodes.map((n) => n.id));
      const scoped = filterEgoHealthIssues(pr.issues, nodeIds);
      return { focusId: id, issues: scoped, byRule: countByRule(scoped) };
    };
    if (wantPersonal) {
      const personal = await withPersonalVault(searchParams, personalHealth);
      if (!personal) return { status: 404, body: { error: 'Asset not found' } };
      return { status: 200, body: personal };
    }
    const report = await cachedHealthCheck(ctx);
    const ego = await buildEgoGraph(ctx.store, id, {
      depth,
      nodeCap,
      healthIssues: report.issues,
    });
    if (ego) {
      const nodeIds = new Set(ego.nodes.map((n) => n.id));
      const scoped = filterEgoHealthIssues(report.issues, nodeIds);
      return {
        status: 200,
        body: { focusId: id, issues: scoped, byRule: countByRule(scoped) },
      };
    }
    if (scopeParam === 'fusion') {
      const personal = await withPersonalVault(searchParams, personalHealth);
      if (personal) return { status: 200, body: personal };
    }
    return { status: 404, body: { error: 'Asset not found' } };
  }

  const egoMatch = /^\/api\/ego\/([^/]+)$/.exec(pathname);
  if (egoMatch) {
    const id = decodeURIComponent(egoMatch[1] ?? '');
    const depth = clampInt(
      searchParams.get('depth'),
      EGO_DEFAULT_DEPTH,
      1,
      5,
    );
    const nodeCap = clampInt(
      searchParams.get('cap'),
      EGO_DEFAULT_NODE_CAP,
      1,
      500,
    );
    const vaultParam = searchParams.get('vault')?.trim();
    const scopeParam = searchParams.get('scope')?.trim();
    const wantPersonal =
      vaultParam === 'personal' || scopeParam === 'personal';
    const fusion = !wantPersonal && scopeParam === 'fusion';

    if (wantPersonal) {
      const personal = await withPersonalVault(searchParams, async (pv, ps) => {
        const pr = await runHealthCheck(pv, ps).catch(() => null);
        const ego = await buildEgoGraph(ps, id, {
          depth,
          nodeCap,
          healthIssues: pr?.issues,
        });
        if (!ego) return null;
        return {
          ...ego,
          vault: 'personal' as const,
          nodes: ego.nodes.map((n) => ({ ...n, vault: 'personal' as const })),
        };
      });
      if (!personal) return { status: 404, body: { error: 'Asset not found' } };
      return { status: 200, body: personal };
    }

    const report = await cachedHealthCheck(ctx);
    const projectEgo = await buildEgoGraph(ctx.store, id, {
      depth,
      nodeCap,
      healthIssues: report.issues,
    });

    if (!fusion) {
      if (!projectEgo) return { status: 404, body: { error: 'Asset not found' } };
      return {
        status: 200,
        body: {
          ...projectEgo,
          vault: 'project' as const,
          nodes: projectEgo.nodes.map((n) => ({
            ...n,
            vault: 'project' as const,
          })),
        },
      };
    }

    // Fusion scope: base from project (or personal if only there), merge the
    // other vault's hop+1 direct neighbors without creating cross-vault links.
    const hints: string[] = [];
    const projectFocus = projectEgo ? await ctx.store.getAsset(id) : null;
    const personalResult = await withPersonalVault(
      searchParams,
      async (pv, ps) => {
        const pr = await runHealthCheck(pv, ps).catch(() => null);
        const healthIssues = pr?.issues;
        let otherFocusId = id;
        let ego = await buildEgoGraph(ps, otherFocusId, {
          depth: 1,
          nodeCap,
          healthIssues,
        });
        if (!ego && projectFocus) {
          const candidates = await ps.queryAssets({
            type: projectFocus.type,
            limit: 200,
          });
          const targetTitle = projectFocus.title.trim().toLowerCase();
          const match = candidates.find(
            (a) => a.title.trim().toLowerCase() === targetTitle,
          );
          if (match) {
            otherFocusId = match.id;
            ego = await buildEgoGraph(ps, otherFocusId, {
              depth: 1,
              nodeCap,
              healthIssues,
            });
          }
        }
        return { ego, otherFocusId };
      },
    );

    if (!projectEgo && !personalResult?.ego) {
      return { status: 404, body: { error: 'Asset not found' } };
    }

    const base = projectEgo ?? personalResult?.ego;
    if (!base) return { status: 404, body: { error: 'Asset not found' } };
    const baseVault = projectEgo ? 'project' : 'personal';
    const mergedNodes: Array<
      (typeof base.nodes)[number] & {
        vault: 'project' | 'personal';
        alsoInPersonal?: boolean;
      }
    > = base.nodes.map((n) => ({ ...n, vault: baseVault }));
    const nodeIds = new Set(mergedNodes.map((n) => n.id));
    const mergedLinks: Array<{
      source: string;
      target: string;
      relationType: string;
      vault: 'project' | 'personal';
    }> = base.links.map((l) => ({ ...l, vault: baseVault }));
    const seenLinks = new Set(
      mergedLinks.map(
        (l) => `${l.vault}|${l.source}|${l.target}|${l.relationType}`,
      ),
    );

    if (!personalResult) {
      hints.push('personal_unavailable');
    } else if (!personalResult.ego) {
      hints.push('personal_no_match');
    } else if (projectEgo) {
      const other = personalResult.ego;
      const otherFocusId = personalResult.otherFocusId;
      const canonical = (nid: string) => (nid === otherFocusId ? id : nid);
      for (const n of other.nodes) {
        if (n.id === otherFocusId) {
          const existing = mergedNodes.find((m) => m.id === id);
          if (existing) existing.alsoInPersonal = true;
          continue;
        }
        if (nodeIds.has(n.id)) continue;
        mergedNodes.push({
          ...n,
          hop: n.hop + 1,
          vault: 'personal' as const,
        });
        nodeIds.add(n.id);
      }
      for (const l of other.links) {
        const source = canonical(l.source);
        const target = canonical(l.target);
        if (source === target) continue;
        const key = `personal|${source}|${target}|${l.relationType}`;
        if (seenLinks.has(key)) continue;
        if (!nodeIds.has(source) || !nodeIds.has(target)) continue;
        seenLinks.add(key);
        mergedLinks.push({
          source,
          target,
          relationType: l.relationType,
          vault: 'personal' as const,
        });
      }
    }

    const sorted = [...mergedNodes].sort(
      (a, b) => a.hop - b.hop || a.id.localeCompare(b.id),
    );
    const truncatedByCap = sorted.length > nodeCap;
    const kept = sorted.slice(0, nodeCap);
    const keptIds = new Set(kept.map((n) => n.id));
    const links = mergedLinks.filter(
      (l) => keptIds.has(l.source) && keptIds.has(l.target),
    );
    return {
      status: 200,
      body: {
        focusId: id,
        depth,
        nodeCap,
        truncated: base.truncated || truncatedByCap,
        totalCandidates: mergedNodes.length,
        nodes: kept,
        links,
        scope: 'fusion',
        vaults: {
          project: Boolean(projectEgo),
          personal: Boolean(personalResult),
        },
        hints,
      },
    };
  }

  return { status: 404, body: { error: 'Not found' } };
}

async function handleExperienceReviewPost(
  ctx: UiApiContext,
  body: unknown,
): Promise<{ status: number; body: unknown }> {
  const payload =
    body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const action = String(payload.action ?? '').trim();
  const id = String(payload.id ?? '').trim();
  if (!action || !id) {
    return { status: 400, body: { error: 'action and id required' } };
  }

  const registry = new OntologyRegistry();
  registry.load(await loadOntology(ctx.vault.ontologyDir));
  const evolver = new OntologyEvolver(ctx.vault.ontologyDir, registry);
  const assetTypes = await createAssetTypeRegistry(ctx.vault.assetTypesDir);
  const deps = { store: ctx.store, registry, evolver, assetTypes };

  try {
    if (action === 'approve') {
      return {
        status: 200,
        body: await approveExperienceCandidate(ctx.vault, deps, id),
      };
    }
    if (action === 'reject') {
      return {
        status: 200,
        body: {
          candidate: await rejectExperienceCandidate(
            ctx.vault,
            id,
            payload.notes ? String(payload.notes) : undefined,
          ),
        },
      };
    }
    if (action === 'merge') {
      const prefer = String(payload.preferExistingId ?? '').trim();
      if (!prefer) {
        return { status: 400, body: { error: 'preferExistingId required' } };
      }
      return {
        status: 200,
        body: await mergeExperienceCandidate(ctx.vault, deps, id, prefer),
      };
    }
    return { status: 400, body: { error: `Unknown action: ${action}` } };
  } catch (err) {
    return {
      status: 400,
      body: { error: err instanceof Error ? err.message : String(err) },
    };
  }
}

/**
 * Ingest pipeline status: config, watermarks per source, today's digest
 * counts, and the __ingest__ schedule tick record.
 */
async function buildIngestReport(
  ctx: UiApiContext,
): Promise<{
  enabled: boolean;
  policy: string;
  schedule: string;
  lastRunAt: string | null;
  runs: { lastOk?: boolean; lastError?: string; lastSlot?: string } | null;
  today: { ingestedCount: number; candidateCount: number };
  sources: Array<{
    platform: string;
    glob: string;
    format: string;
    watermarks: Array<{
      sessionId: string;
      rawPath: string;
      size: number;
      lastMessageIdx: number;
      updatedAt: string;
    }>;
  }>;
  degradedFromAuto: boolean;
}> {
  const config = await ctx.vault.getConfig();
  const ingest = config.ingest;

  const state = await loadIngestState(ctx.vault);
  const sched = await loadScheduleState(ctx.vault);
  const ingestRun = sched.runs.__ingest__;

  const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const digestPath = path.join(
    ctx.vault.auditDir,
    'proposals',
    `ingest-${today}.json`,
  );
  let items: Array<{ status?: string }> = [];
  try {
    const raw = await fs.readFile(digestPath, 'utf8');
    const parsed = JSON.parse(raw) as { items?: Array<{ status?: string }> };
    items = Array.isArray(parsed.items) ? parsed.items : [];
  } catch {
    items = [];
  }
  const ingestedCount = items.length;
  const candidateCount = items.filter((i) => i.status !== 'draft').length;

  const byPlatform = new Map<string, typeof state.watermarks[string][]>();
  for (const wm of Object.values(state.watermarks)) {
    const list = byPlatform.get(wm.platform) ?? [];
    list.push(wm);
    byPlatform.set(wm.platform, list);
  }

  const sources = ingest.sources.map((s) => ({
    platform: s.platform,
    glob: s.glob,
    format: s.format,
    watermarks: (byPlatform.get(s.platform) ?? []).map((w) => ({
      sessionId: w.sessionId,
      rawPath: w.rawPath,
      size: w.size,
      lastMessageIdx: w.lastMessageIdx,
      updatedAt: w.updatedAt,
    })),
  }));

  return {
    enabled: ingest.enabled,
    policy: ingest.policy,
    schedule: ingest.schedule ?? '',
    lastRunAt: state.lastRunAt ?? null,
    runs: ingestRun
      ? {
          lastOk: ingestRun.lastOk,
          lastError: ingestRun.lastError,
          lastSlot: ingestRun.lastSlot,
        }
      : null,
    today: { ingestedCount, candidateCount },
    sources,
    degradedFromAuto: ingest.policy === 'auto' && !ingest.autoReview,
  };
}

interface StatsVaultSnapshot {
  assets: number;
  byType: Record<string, number>;
  byProject: Record<string, number>;
  recentD7: number;
  recentD30: number;
  healthIssues: number;
  healthByRule: Record<string, number>;
  ingestDigest: number;
  experienceCandidates: number;
  store: SqliteStore;
  owned: boolean;
}

/**
 * Snapshot one vault's stats. When `open` is true the vault is opened fresh
 * (personal vault) and its store must be closed by the caller via `owned`.
 * `health` is injected so project vaults reuse the 15s health cache while
 * freshly-opened personal vaults scan once.
 */
async function snapshotVaultStats(
  vault: Vault,
  store: SqliteStore,
  options: { open?: boolean; today: Date; health: () => Promise<HealthReport> },
): Promise<StatsVaultSnapshot> {
  const assets = await store.countAssets();
  // I2: exact GROUP BY counts, not a 1000-row scan.
  const byType = await store.countByField('type');
  const byProject = await store.countByField('project');
  let recentD7 = 0;
  let recentD30 = 0;
  const d7 = options.today.getTime() - 7 * 24 * 3600 * 1000;
  const d30 = options.today.getTime() - 30 * 24 * 3600 * 1000;
  const recentRows = await store.queryAssets({ limit: 1000 });
  for (const a of recentRows) {
    const ts = Date.parse(a.timestamp);
    if (!Number.isNaN(ts)) {
      if (ts >= d7) recentD7 += 1;
      if (ts >= d30) recentD30 += 1;
    }
  }
  let ingestDigest = 0;
  try {
    const today = options.today.toISOString().slice(0, 10).replace(/-/g, '');
    const digestPath = path.join(
      vault.auditDir,
      'proposals',
      `ingest-${today}.json`,
    );
    const parsed = JSON.parse(await fs.readFile(digestPath, 'utf8')) as {
      items?: unknown[];
    };
    ingestDigest = Array.isArray(parsed.items) ? parsed.items.length : 0;
  } catch {
    ingestDigest = 0;
  }
  let experienceCandidates = 0;
  try {
    experienceCandidates = (await listExperienceCandidates(vault, { status: 'open' })).length;
  } catch {
    experienceCandidates = 0;
  }
  let healthIssues = 0;
  let healthByRule: Record<string, number> = {};
  try {
    const report = await options.health();
    healthIssues = report.issues.length;
    for (const issue of report.issues) {
      healthByRule[issue.rule] = (healthByRule[issue.rule] ?? 0) + 1;
    }
  } catch {
    /* keep zeros */
  }
  return {
    assets,
    byType,
    byProject,
    recentD7,
    recentD30,
    healthIssues,
    healthByRule,
    ingestDigest,
    experienceCandidates,
    store,
    owned: options.open === true,
  };
}

/**
 * Aggregate stats for the UI stats tab. `scope` controls which vaults are
 * counted: project (default), personal, or fusion (sum of both).
 */
async function buildStatsReport(
  ctx: UiApiContext,
  searchParams: URLSearchParams,
): Promise<Record<string, unknown>> {
  const scopeRaw = searchParams.get('scope')?.trim();
  const scope =
    scopeRaw === 'personal' || scopeRaw === 'fusion' ? scopeRaw : 'project';
  const windowHours = clampInt(searchParams.get('windowHours'), 24, 1, 168);
  const homedir = searchParams.get('homedir')?.trim() || undefined;
  const now = new Date();

  const mergeSnapshots = (
    snaps: StatsVaultSnapshot[],
  ): {
    assets: number;
    byType: Record<string, number>;
    byProject: Record<string, number>;
    recentD7: number;
    recentD30: number;
    healthIssues: number;
    healthByRule: Record<string, number>;
    ingestDigest: number;
    experienceCandidates: number;
  } => {
    const byType: Record<string, number> = {};
    const byProject: Record<string, number> = {};
    const healthByRule: Record<string, number> = {};
    let assets = 0;
    let recentD7 = 0;
    let recentD30 = 0;
    let healthIssues = 0;
    let ingestDigest = 0;
    let experienceCandidates = 0;
    for (const s of snaps) {
      assets += s.assets;
      recentD7 += s.recentD7;
      recentD30 += s.recentD30;
      healthIssues += s.healthIssues;
      ingestDigest += s.ingestDigest;
      experienceCandidates += s.experienceCandidates;
      for (const [k, v] of Object.entries(s.byType)) byType[k] = (byType[k] ?? 0) + v;
      for (const [k, v] of Object.entries(s.byProject)) byProject[k] = (byProject[k] ?? 0) + v;
      for (const [k, v] of Object.entries(s.healthByRule)) healthByRule[k] = (healthByRule[k] ?? 0) + v;
    }
    return {
      assets,
      byType,
      byProject,
      recentD7,
      recentD30,
      healthIssues,
      healthByRule,
      ingestDigest,
      experienceCandidates,
    };
  };

  const personalRoot = await resolvePersonalVaultRoot({
    ...(homedir ? { homedir } : {}),
  }).catch(() => null);
  let personalAvailable = false;
  let personalSnap: StatsVaultSnapshot | null = null;
  if (personalRoot && scope !== 'project') {
    const { createVault } = await import('@kmind/core');
    const pv = createVault(personalRoot);
    if (await pv.exists()) {
      const ps = new SqliteStore(pv.indexPath);
      try {
        await ps.migrate();
        personalSnap = await snapshotVaultStats(pv, ps, {
          open: true,
          today: now,
          health: () => runHealthCheck(pv, ps),
        });
        personalAvailable = true;
      } catch {
        personalSnap = null;
        personalAvailable = false;
      } finally {
        // I3: always close personal store on error path; normal path closes
        // via the owned-store loop below.
        if (!personalSnap) ps.close();
      }
    }
  }

  const includeProject = scope !== 'personal';
  const snaps: StatsVaultSnapshot[] = [];
  if (includeProject) {
    // I1: reuse 15s health cache for project vault.
    snaps.push(
      await snapshotVaultStats(ctx.vault, ctx.store, {
        today: now,
        health: () => cachedHealthCheck(ctx),
      }),
    );
  }
  if (personalSnap) snaps.push(personalSnap);
  const merged = mergeSnapshots(snaps);

  const recall = await summarizeSearchQueryLogs({
    auditDir: ctx.vault.auditDir,
    windowHours,
  });

  for (const s of snaps) {
    if (s.owned) s.store.close();
  }

  return {
    scope,
    personalAvailable,
    totals: { assets: merged.assets },
    byType: merged.byType,
    byProject: merged.byProject,
    recent: { d7: merged.recentD7, d30: merged.recentD30 },
    health: { issueCount: merged.healthIssues, byRule: merged.healthByRule },
    pendingReview: {
      ingestDigest: merged.ingestDigest,
      experienceCandidates: merged.experienceCandidates,
    },
    recall,
  };
}

/**
 * Lightweight platform inventory for the UI: ledger + path existence only
 * (skipVerifyCommand — never spawn verify subprocesses from a poll route).
 */
async function buildPluginsReport(): Promise<{
  platforms: Array<{
    id: string;
    label: string;
    kind: string;
    versionRange?: string;
    installed: boolean;
    detected: boolean;
    doctor: { ok: boolean; checks: Array<{ code: string; ok: boolean; message: string }> };
  }>;
}> {
  const rows = await listPlatforms({ skipVerifyCommand: true });
  const reports = await Promise.all(
    rows.map((r) =>
      doctorPlatform(r.id, { skipVerifyCommand: true }).catch(() => ({
        id: r.id,
        ok: false,
        checks: [
          { code: 'doctor_error', ok: false, message: 'doctor failed' },
        ],
      })),
    ),
  );
  const byId = new Map(reports.map((r) => [r.id, r]));
  return {
    platforms: rows.map((r) => {
      const doc = byId.get(r.id);
      return {
        id: r.id,
        label: r.label,
        kind: r.kind,
        ...(r.versionRange ? { versionRange: r.versionRange } : {}),
        installed: r.installed,
        detected: r.detected,
        doctor: { ok: doc?.ok ?? false, checks: doc?.checks ?? [] },
      };
    }),
  };
}

async function cachedHealthCheck(ctx: UiApiContext): Promise<HealthReport> {  const now = Date.now();
  if (
    healthCache &&
    healthCache.vaultRoot === ctx.vault.root &&
    healthCache.expiresAt > now
  ) {
    return healthCache.report;
  }
  const report = await runHealthCheck(ctx.vault, ctx.store);
  healthCache = {
    report,
    expiresAt: now + HEALTH_CACHE_TTL_MS,
    vaultRoot: ctx.vault.root,
  };
  return report;
}

function parseTypes(raw: string | null): KnowledgeType[] {
  if (!raw?.trim()) return [];
  const out: KnowledgeType[] = [];
  for (const part of raw.split(',')) {
    const t = part.trim();
    const parsed = KnowledgeTypeIdSchema.safeParse(t);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

async function listUiSearchQueries(
  ctx: UiApiContext,
  searchParams: URLSearchParams,
): Promise<{
  count: number;
  queries: Awaited<ReturnType<typeof listSearchQueryLogs>>;
}> {
  const windowHours = clampInt(searchParams.get('hours'), 168, 1, 24 * 30);
  const limit = clampInt(searchParams.get('limit'), 100, 1, 500);
  const kindRaw = searchParams.get('kind')?.trim();
  const kind = kindRaw === 'search' || kindRaw === 'pack' ? kindRaw : undefined;
  const project = await listSearchQueryLogs({
    auditDir: ctx.vault.auditDir,
    windowHours,
    limit,
    kind,
  });
  const personal =
    (await withPersonalVault(searchParams, (pv) =>
      listSearchQueryLogs({
        auditDir: pv.auditDir,
        windowHours,
        limit,
        kind,
      }),
    )) ?? [];
  const seen = new Set<string>();
  const queries = [...project, ...personal]
    .filter((row) => {
      const key = row.id ?? `${row.timestamp}:${row.query}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    .slice(0, limit);
  return { count: queries.length, queries };
}

async function getUiSearchQuery(
  ctx: UiApiContext,
  id: string,
  searchParams: URLSearchParams,
) {
  const project = await getSearchQueryLog(ctx.vault.auditDir, id);
  if (project) return project;
  return withPersonalVault(searchParams, (pv) =>
    getSearchQueryLog(pv.auditDir, id),
  );
}

function clampInt(
  raw: string | null,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw == null || raw === '') return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function countByRule(issues: HealthIssue[]): Record<string, number> {
  const byRule: Record<string, number> = {};
  for (const issue of issues) {
    byRule[issue.rule] = (byRule[issue.rule] ?? 0) + 1;
  }
  return byRule;
}

/**
 * Open the personal vault read-only for the duration of `fn`; always closes the
 * store. Returns null when the personal vault is unavailable or `fn` throws.
 */
async function withPersonalVault<T>(
  searchParams: URLSearchParams,
  fn: (vault: Vault, store: SqliteStore) => Promise<T>,
): Promise<T | null> {
  const homedir = searchParams.get('homedir')?.trim() || undefined;
  const personalRoot = await resolvePersonalVaultRoot({
    ...(homedir ? { homedir } : {}),
  }).catch(() => null);
  if (!personalRoot) return null;
  const pv = createVault(personalRoot);
  if (!(await pv.exists())) return null;
  const ps = new SqliteStore(pv.indexPath);
  try {
    await ps.migrate();
    return await fn(pv, ps);
  } catch {
    return null;
  } finally {
    ps.close();
  }
}
