import path from 'node:path';
import { promises as fs } from 'node:fs';
import {
  type QueryEngine,
  type Vault,
  BlobStore,
  createPipeline,
  SqliteStore,
  OntologyRegistry,
  loadOntology,
  createAssetTypeRegistry,
  Exporter,
  Importer,
  AuditLogger,
  appendSearchQueryLog,
  sanitizeTitle,
  assertProjectRecallGate,
  assessCaptureQuality,
  collectWriteConflicts,
  assessProjectCoverage,
  assessOverviewChildrenDepth,
  attachProtocolToCoverage,
  buildCaptureSuggestions,
  inferCodeRootFromVault,
  parseAsOf,
  buildBootstrapPlanForVault,
  buildDigPacket,
  hashBootstrapPlan,
  loadBootstrapProgress,
  loadEvolutionQueue,
  markBootstrapProgressTask,
  markFeatureTreeTaskDone,
  shardFeatureTree,
  normalizeApplicability,
  resolveBootstrapCandidateType,
  runEvolutionScan,
  isOverviewTitle,
  MarkdownStore,
  retireExpired,
  deprecateAllExpired,
  summarizeDelegateGroups,
  summarizeSearchQueryLogs,
  appendRecallFeedback,
  maybeStageMissingContentCandidate,
  DEFAULT_PACK_MAX_CHARS,
  createCaptureProposal,
  commitCaptureProposal,
  loadCaptureProposal,
  addIndustry,
  addLanguage,
  approveExperienceCandidate,
  buildExperienceDigest,
  capturePersonalExperience,
  confirmExperienceDrafts,
  createExperienceCandidate,
  deleteExperienceAsset,
  deleteExperienceCandidate,
  initPersonalGitSync,
  listExperienceCandidates,
  listMineRepos,
  loadTaxonomy,
  mergeExperienceCandidate,
  personalGitHistory,
  personalGitSyncStatus,
  pullPersonalGitSync,
  pushPersonalGitSync,
  registerMineRepo,
  rejectExperienceCandidate,
  retryPersonalGitSync,
  runExperienceMine,
  unregisterMineRepo,
  OntologyEvolver,
  type AssetTypeRegistry,
  type ExportFilter,
  type ImportConflictPolicy,
} from '@kmind/core';
import {
  AssetLinkSchema,
  DigTaskStatusEnum,
  GENERAL_INDUSTRY_ID,
  KnowledgeTypeIdSchema,
  KnowledgeAssetIdPattern,
  RecallCauseEnum,
  type ContextPack,
  type KnowledgeType,
  KMindError,
} from '@kmind/shared';
import { MCP_TOOLS, type ToolEffect } from './tools.js';
import { LruTtlCache } from './cache.js';

/**
 * P1-5 session dedup: pack fingerprints already served by this MCP server
 * process (one process ≈ one agent session, 2h window, capped LRU).
 */
const packRecalled = new LruTtlCache<true>(200, 2 * 60 * 60 * 1000);

/**
 * On a repeated pack with the same visible content, hint `alreadyRecalled`
 * and drop the body excerpt — the agent should reuse the earlier result
 * instead of re-injecting the same knowledge into context.
 */
export function markAlreadyRecalled(pack: ContextPack): void {
  if (!pack.fingerprint) return;
  if (packRecalled.get(pack.fingerprint)) {
    pack.hints.push(`alreadyRecalled:${pack.fingerprint}`);
    if (pack.focus) pack.focus.bodyExcerpt = '';
    return;
  }
  packRecalled.set(pack.fingerprint, true);
}

export interface HandlerContext {
  vault: Vault;
  engine: QueryEngine;
  store: SqliteStore;
  autoApprove: string[];
  terminal?: string;
  assetTypes?: AssetTypeRegistry;
  /** Dual-vault: personal vault path when available. */
  personalVaultPath?: string | null;
  projectVaultPath?: string | null;
  personalVaultAvailable?: boolean;
  personalVault?: Vault | null;
  personalStore?: SqliteStore | null;
  personalEngine?: QueryEngine | null;
  /** How this call resolved the project vault. */
  locateMode?: 'roots' | 'explicit' | 'pin' | 'cwd' | 'unresolved';
}

function personalWriteContext(ctx: HandlerContext): HandlerContext {
  if (!ctx.personalVault || !ctx.personalStore || !ctx.personalEngine) {
    return ctx;
  }
  return {
    ...ctx,
    vault: ctx.personalVault,
    store: ctx.personalStore,
    engine: ctx.personalEngine,
    assetTypes: undefined,
  };
}

function wantsPersonalWrite(name: string, args: Record<string, unknown>): boolean {
  if (name.startsWith('kmind_experience_')) return true;
  if (name === 'kmind_capture_commit') return false;
  const project = typeof args.project === 'string' ? args.project.trim() : '';
  return project === 'personal';
}

const cache = new LruTtlCache<unknown>(256, 30_000);

/**
 * Handle an MCP tool call. Returns compact JSON-serializable payload.
 */
export async function handleToolCall(
  name: string,
  args: Record<string, unknown> | undefined,
  ctx: HandlerContext,
): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> {
  const callArgs = args ?? {};
  if (wantsPersonalWrite(name, callArgs)) {
    ctx = personalWriteContext(ctx);
  }
  const tool = MCP_TOOLS.find((t) => t.name === name);
  const audit = new AuditLogger(ctx.vault.auditDir);
  const effect: ToolEffect = tool?.effect ?? 'sensitive';

  const allowed = await authorize(name, effect, ctx.autoApprove);
  await audit.record({
    terminal: ctx.terminal,
    tool: name,
    argsSummary: JSON.stringify(args ?? {}).slice(0, 200),
    decision: allowed ? 'allowed' : 'blocked',
    reason: allowed ? 'policy ok' : 'write/sensitive not auto-approved',
  });

  if (!allowed) {
    return textResult(
      { error: 'blocked', suggestion: `Add ${name} to mcp.autoApprove or confirm` },
      true,
    );
  }

  try {
    const result = await dispatch(name, callArgs, ctx);
    return textResult(result);
  } catch (err) {
    return textResult(
      { error: err instanceof Error ? err.message : String(err) },
      true,
    );
  }
}

async function authorize(
  name: string,
  effect: ToolEffect,
  autoApprove: string[],
): Promise<boolean> {
  if (effect === 'read') return true;
  if (autoApprove.includes(name) || autoApprove.includes('*')) return true;
  // Local-first default: allow write/sensitive when autoApprove empty for CLI-driven mcp-serve
  // Gate can be tightened via KMIND_MCP_STRICT=1
  if (process.env.KMIND_MCP_STRICT === '1') return false;
  return true;
}

async function dispatch(
  name: string,
  args: Record<string, unknown>,
  ctx: HandlerContext,
): Promise<unknown> {
  switch (name) {
    case 'kmind_search': {
      const key = `search:${ctx.vault.root}:${JSON.stringify(args)}`;
      const query = String(args.query ?? '');
      const project =
        typeof args.project === 'string' && args.project.trim()
          ? args.project.trim()
          : undefined;
      const type = args.type as never;
      const limit = Number(args.limit ?? 10);
      const includeStale = args.includeStale === true;
      const asOf = readAsOf(args);
      if (typeof asOf === 'object') return asOf;
      const hit = cache.get(key);
      if (hit) {
        const cached = hit as Array<{
          id: string;
          title?: string;
          score: number;
          matchedBy?: string[];
        }>;
        // Cache hits skip engine.search — still append a query log for every MCP call.
        const hits = cached.map((r) => ({
          id: r.id,
          score: r.score,
          matchedBy: r.matchedBy,
          title: r.title,
          role: 'result' as const,
        }));
        await appendSearchQueryLog(ctx.vault.auditDir, {
          kind: 'search',
          query: query.trim(),
          project,
          type,
          limit,
          resultCount: cached.length,
          topHits: hits.slice(0, 5),
          hits,
          empty: cached.length === 0,
          latencyMs: 0,
          source: 'mcp',
          cacheHit: true,
          hints: ['cache_hit'],
        });
        return hit;
      }
      const scopeArg =
        args.scope === 'project' ||
        args.scope === 'personal' ||
        args.scope === 'all'
          ? args.scope
          : undefined;
      // Omit scope when unset so ScopedQueryEngine uses config defaultScope.
      const results = await ctx.engine.search({
        query,
        type,
        project,
        limit,
        includeStale,
        asOf,
        source: 'mcp',
        ...(scopeArg ? { scope: scopeArg } : {}),
      } as Parameters<typeof ctx.engine.search>[0]);
      const payload = results.map((r) => ({
        id: r.asset.id,
        title: r.asset.title,
        score: r.score,
        matchedBy: r.matchedBy,
        type: r.asset.type,
        stale: r.stale === true,
        vault: r.vault,
        vaultRoot: r.vaultRoot,
      }));
      cache.set(key, payload);
      return payload;
    }
    case 'kmind_vaults': {
      return {
        projectVault: ctx.projectVaultPath ?? null,
        personalVault: ctx.personalVaultPath ?? null,
        personalVaultAvailable: Boolean(ctx.personalVaultAvailable),
        writeVault: ctx.vault.root,
        locateMode: ctx.locateMode ?? (ctx.projectVaultPath ? 'pin' : 'unresolved'),
      };
    }
    case 'kmind_get': {
      const id = String(args.id ?? '');
      const asset = await ctx.engine.getById(id);
      if (!asset) return { error: 'not_found', id };
      return {
        id: asset.id,
        title: asset.title,
        type: asset.type,
        project: asset.project,
        status: asset.status,
        confidence: asset.confidence,
        tags: asset.tags,
        related: asset.related,
        links: asset.links,
        source: asset.source,
        metadata: asset.metadata,
        body: asset.body,
        vault:
          asset.project === 'personal'
            ? 'personal'
            : ctx.projectVaultPath
              ? 'project'
              : undefined,
      };
    }
    case 'kmind_problem_status': {
      return ctx.engine.problemStatus(String(args.id ?? ''));
    }
    case 'kmind_retire_expired': {
      const action = String(args.action ?? '').trim();
      const assets = await ctx.store.queryAssets({ limit: 100_000 });
      const markdown = new MarkdownStore(ctx.vault.knowledgeDir);
      const dryRun = Boolean(args.dryRun);
      const project =
        typeof args.project === 'string' && args.project.trim()
          ? args.project.trim()
          : undefined;
      const id =
        typeof args.id === 'string' && args.id.trim()
          ? args.id.trim()
          : undefined;
      const by =
        typeof args.by === 'string' && args.by.trim()
          ? args.by.trim()
          : undefined;
      const expiresAt =
        typeof args.expiresAt === 'string' ? args.expiresAt : undefined;
      if (action === 'deprecate-all') {
        return deprecateAllExpired({
          store: ctx.store,
          markdown,
          assets,
          project: project ?? '',
        dryRun,
        auditDir: ctx.vault.auditDir,
      });
    }
    return retireExpired({
      store: ctx.store,
      markdown,
      assets,
      action: action as 'list' | 'deprecate' | 'supersede' | 'refresh',
      id,
      by,
      project,
      expiresAt,
      dryRun,
      auditDir: ctx.vault.auditDir,
    });
    }
    case 'kmind_coverage': {
      const project = String(args.project ?? '').trim();
      if (!project || project === 'global') {
        return {
          error: 'project_required',
          suggestion: '传明确 project（禁止缺省/global）',
        };
      }
      const topic =
        typeof args.topic === 'string' && args.topic.trim()
          ? args.topic.trim()
          : undefined;
      const hubId =
        typeof args.hubId === 'string' && args.hubId.trim()
          ? args.hubId.trim()
          : undefined;
      return ctx.engine.coverage({ project, topic, hubId });
    }
    case 'kmind_bootstrap_preview': {
      const project = String(args.project ?? '').trim();
      if (!project || project === 'global') {
        return {
          error: 'project_required',
          suggestion: '传明确 project（禁止缺省/global）',
        };
      }
      const repoArg =
        typeof args.repoPath === 'string' && args.repoPath.trim()
          ? args.repoPath.trim()
          : undefined;
      const repoRoot = repoArg
        ? path.resolve(repoArg)
        : inferCodeRootFromVault(ctx.vault.root);
      const plan = await buildBootstrapPlanForVault(ctx.vault, ctx.store, {
        project,
        repoRoot,
      });
      return {
        ...plan,
        note: 'BootstrapPlan is a dig checklist only — not knowledge complete. Dig per DigGroup / kmind_bootstrap_delegate, then capture_suggest→capture, then kmind_coverage.',
      };
    }
    case 'kmind_bootstrap_status': {
      const project = String(args.project ?? '').trim();
      if (!project || project === 'global') {
        return { error: 'project_required' };
      }
      const progress = await loadBootstrapProgress(ctx.vault, project);
      return progress ?? { project, tasks: [], note: 'no progress yet' };
    }
    case 'kmind_bootstrap_mark': {
      const project = String(args.project ?? '').trim();
      const taskId = String(args.taskId ?? '').trim();
      const statusParse = DigTaskStatusEnum.safeParse(String(args.status ?? ''));
      if (!project || project === 'global' || !taskId || !statusParse.success) {
        return {
          error: 'invalid_args',
          suggestion: 'project + taskId + status(todo|capturing|done)',
        };
      }
      const repoArg =
        typeof args.repoPath === 'string' && args.repoPath.trim()
          ? path.resolve(args.repoPath.trim())
          : inferCodeRootFromVault(ctx.vault.root);
      const plan = await buildBootstrapPlanForVault(ctx.vault, ctx.store, {
        project,
        repoRoot: repoArg,
      });
      const known = plan.groups.some((g) =>
        g.tasks.some((t) => t.id === taskId),
      );
      if (!known) {
        return { error: 'unknown_task', taskId };
      }
      const assetId =
        typeof args.assetId === 'string' && args.assetId.trim()
          ? args.assetId.trim()
          : undefined;
      const { path: file, progress } = await markBootstrapProgressTask({
        vault: ctx.vault,
        project,
        repoRoot: repoArg,
        taskId,
        status: statusParse.data,
        assetId,
        planHash: hashBootstrapPlan(plan),
      });
      return { ok: true, path: file, progress };
    }
    case 'kmind_bootstrap_delegate': {
      const project = String(args.project ?? '').trim();
      if (!project || project === 'global') {
        return { error: 'project_required' };
      }
      const repoArg =
        typeof args.repoPath === 'string' && args.repoPath.trim()
          ? path.resolve(args.repoPath.trim())
          : inferCodeRootFromVault(ctx.vault.root);
      const plan = await buildBootstrapPlanForVault(ctx.vault, ctx.store, {
        project,
        repoRoot: repoArg,
      });
      const groupLabel =
        typeof args.groupLabel === 'string' && args.groupLabel.trim()
          ? args.groupLabel.trim()
          : undefined;
      if (!groupLabel) {
        const summary = summarizeDelegateGroups(plan);
        return {
          project,
          ...summary,
          note: 'Pass groupLabel for a DigPacket; prefer recommendedNext when set',
        };
      }
      try {
        const packet = buildDigPacket({
          plan,
          groupLabel,
          skipDone: true,
        });
        return packet;
      } catch (err) {
        return {
          error: 'unknown_group',
          message: err instanceof Error ? err.message : String(err),
        };
      }
    }
    case 'kmind_related': {
      const id = String(args.id);
      const depth = Number(args.depth ?? 1);
      const key = `related:${ctx.vault.root}:${id}:${depth}`;
      const hit = cache.get(key);
      if (hit) return hit;
      const related = await ctx.engine.related(id, depth);
      const payload = related.map((a) => ({ id: a.id, title: a.title, type: a.type }));
      cache.set(key, payload);
      return payload;
    }
    case 'kmind_status': {
      // Short TTL: assetCount changes after capture/compile.
      const key = `status:${ctx.vault.root}`;
      const hit = cache.get(key);
      if (hit) return hit;
      const status = await ctx.engine.status();
      cache.set(key, status, 5_000);
      return status;
    }
    case 'kmind_recall_stats': {
      const project =
        typeof args.project === 'string' && args.project.trim()
          ? args.project.trim()
          : undefined;
      let windowHours = 24;
      if (typeof args.windowHours === 'number' && Number.isFinite(args.windowHours)) {
        windowHours = Math.floor(args.windowHours);
      } else if (
        typeof args.windowHours === 'string' &&
        args.windowHours.trim()
      ) {
        windowHours = Math.floor(Number(args.windowHours));
      }
      if (!Number.isFinite(windowHours) || windowHours < 1) windowHours = 1;
      if (windowHours > 168) windowHours = 168;
      return summarizeSearchQueryLogs({
        auditDir: ctx.vault.auditDir,
        windowHours,
        project,
      });
    }
    case 'kmind_recall_feedback': {
      if (typeof args.useful !== 'boolean') {
        return {
          error: 'invalid_args',
          suggestion: 'useful must be boolean',
        };
      }
      const causeRaw =
        typeof args.cause === 'string' && args.cause.trim()
          ? args.cause.trim()
          : undefined;
      let cause: ReturnType<typeof RecallCauseEnum.parse> | undefined;
      if (causeRaw) {
        const parsed = RecallCauseEnum.safeParse(causeRaw);
        if (!parsed.success) {
          return {
            error: 'invalid_args',
            suggestion: `cause must be one of: ${RecallCauseEnum.options.join(' | ')}`,
          };
        }
        cause = parsed.data;
      }
      const project =
        typeof args.project === 'string' && args.project.trim()
          ? args.project.trim()
          : undefined;
      const applied =
        typeof args.applied === 'boolean' ? args.applied : undefined;
      const changedFiles = Array.isArray(args.changedFiles)
        ? args.changedFiles
            .filter((v): v is string => typeof v === 'string')
            .map((v) => v.trim())
            .filter(Boolean)
        : undefined;
      const changedDecision =
        typeof args.changedDecision === 'string' && args.changedDecision.trim()
          ? args.changedDecision.trim()
          : undefined;
      const path = await appendRecallFeedback(ctx.vault.auditDir, {
        useful: args.useful,
        focusId:
          typeof args.focusId === 'string' && args.focusId.trim()
            ? args.focusId.trim()
            : undefined,
        query:
          typeof args.query === 'string' && args.query.trim()
            ? args.query.trim()
            : undefined,
        note:
          typeof args.note === 'string' && args.note.trim()
            ? args.note.trim()
            : undefined,
        ...(cause ? { cause } : {}),
        ...(project ? { project } : {}),
        applied,
        changedFiles: changedFiles?.length ? changedFiles : undefined,
        changedDecision,
        source: 'mcp',
      });
      // P2-8 flywheel: repeated missing_content stages a draft candidate.
      let recallGap: { created?: string; missingCount: number } | undefined;
      if (cause === 'missing_content' && project) {
        try {
          const gap = await maybeStageMissingContentCandidate(
            ctx.vault,
            project,
          );
          recallGap = {
            missingCount: gap.missingCount,
            ...(gap.created ? { created: gap.created.id } : {}),
          };
        } catch {
          /* staging is best-effort */
        }
      }
      return {
        ok: true,
        path,
        useful: args.useful,
        ...(cause ? { cause } : {}),
        ...(project ? { project } : {}),
        ...(applied !== undefined ? { applied } : {}),
        ...(recallGap ? { recallGap } : {}),
      };
    }
    case 'kmind_ontology_describe': {
      const registry = new OntologyRegistry();
      registry.load(await loadOntology(ctx.vault.ontologyDir));
      return registry.describe(args.class as string | undefined);
    }
    case 'kmind_asset_types': {
      const assetTypes = await resolveAssetTypes(ctx);
      const id =
        typeof args.id === 'string' && args.id.trim() ? args.id.trim() : undefined;
      if (id) {
        const def = assetTypes.get(id);
        if (!def) return { error: 'not_found', id };
        const all = assetTypes.describeAll().find((t) => t.id === id);
        return all ?? { error: 'not_found', id };
      }
      const includeDisabled = args.includeDisabled === true;
      return {
        types: includeDisabled
          ? assetTypes.describeAll()
          : assetTypes.describeEnabled(),
      };
    }
    case 'kmind_pack': {
      const id =
        typeof args.id === 'string' && args.id.trim()
          ? args.id.trim()
          : undefined;
      const query =
        typeof args.query === 'string' && args.query.trim()
          ? args.query.trim()
          : undefined;
      const files = readStringList(args.files, 20);
      const symbols = readStringList(args.symbols, 20);
      const diff =
        typeof args.diff === 'string' && args.diff.trim()
          ? args.diff.slice(0, 20_000)
          : undefined;
      const excludeIds = readStringList(args.excludeIds, 40);
      if (!id && !query && files.length === 0 && symbols.length === 0 && !diff) {
        return {
          error: 'id_or_query_required',
          suggestion: 'Pass id (k-…), query, files, symbols, or diff for Context Pack',
        };
      }
      const depth = Number(args.depth ?? 1);
      const neighborCap = Number(args.neighborCap ?? 24);
      const includeStale = args.includeStale === true;
      const asOf = readAsOf(args);
      if (typeof asOf === 'object') return asOf;
      const scopeArg =
        args.scope === 'project' ||
        args.scope === 'personal' ||
        args.scope === 'all'
          ? args.scope
          : undefined;
      const detailArg =
        typeof args.detail === 'string' ? args.detail.trim() : undefined;
      const detail =
        detailArg === 'brief' || detailArg === 'standard' || detailArg === 'full'
          ? detailArg
          : undefined;
      const rawMaxChars = args.maxChars;
      const validMaxChars =
        typeof rawMaxChars === 'number' &&
        Number.isFinite(rawMaxChars) &&
        rawMaxChars > 0
          ? rawMaxChars
          : undefined;
      const invalidMaxChars =
        rawMaxChars !== undefined && validMaxChars === undefined;
      const pack = await ctx.engine.pack({
        id,
        query,
        project:
          typeof args.project === 'string' && args.project.trim()
            ? args.project.trim()
            : undefined,
        type:
          typeof args.type === 'string' && args.type.trim()
            ? (args.type.trim() as never)
            : undefined,
        depth: Number.isFinite(depth) ? depth : 1,
        neighborCap: Number.isFinite(neighborCap) ? neighborCap : 24,
        ...(detail ? { detail } : {}),
        ...(validMaxChars !== undefined ? { maxChars: validMaxChars } : {}),
        includeStale,
        asOf,
        ...(files.length ? { files } : {}),
        ...(symbols.length ? { symbols } : {}),
        ...(diff ? { diff } : {}),
        ...(excludeIds.length ? { excludeIds } : {}),
        source: 'mcp',
        ...(scopeArg ? { scope: scopeArg } : {}),
      } as Parameters<typeof ctx.engine.pack>[0]);
      if (detailArg && !detail) {
        pack.hints.push(`invalid detail=${detailArg}，已回落 standard`);
      }
      if (invalidMaxChars) {
        pack.hints.push(
          `invalid max_chars=${String(rawMaxChars)}，已回落默认 ${DEFAULT_PACK_MAX_CHARS[detail ?? 'standard']}`,
        );
      }
      markAlreadyRecalled(pack);
      return pack;
    }
    case 'kmind_evolution_queue': {
      if (args.refresh === true) {
        await runEvolutionScan(ctx.vault, ctx.store);
      }
      const queue = await loadEvolutionQueue(ctx.vault);
      if (typeof args.packetId === 'string' && args.packetId.trim()) {
        const item = queue.items.find((i) => i.id === args.packetId);
        if (!item?.rewritePacket) {
          return { error: 'packet_not_found', packetId: args.packetId };
        }
        return {
          id: item.id,
          code: item.code,
          message: item.message,
          rewritePacket: item.rewritePacket,
        };
      }
      const includeClosed = args.includeClosed === true;
      const limit = Math.min(200, Math.max(1, Number(args.limit ?? 50)));
      const project =
        typeof args.project === 'string' && args.project.trim()
          ? args.project.trim()
          : undefined;
      let items = includeClosed
        ? queue.items
        : queue.items.filter((i) => i.status === 'open');
      if (project) {
        items = items.filter((i) => i.project === project);
      }
      return {
        scannedAt: queue.scannedAt,
        summary: queue.summary,
        items: items.slice(0, limit),
        note: 'Diagnosis only — capture/fix manually; then kmind evolution ack <id>',
      };
    }
    case 'kmind_capture_suggest': {
      const content = String(args.content ?? '');
      const project = String(args.project ?? '').trim();
      if (!content.trim()) {
        return { error: 'content_required' };
      }
      if (!project || project === 'global') {
        return {
          error: 'project_required',
          suggestion: '传明确 project（禁止缺省/global）',
        };
      }
      const title = sanitizeTitle(
        String(args.title ?? content.split('\n')[0] ?? 'untitled'),
      );
      const typeParse = KnowledgeTypeIdSchema.safeParse(args.type);
      const related = Array.isArray(args.related)
        ? args.related.filter((x): x is string => typeof x === 'string')
        : undefined;
      const links = Array.isArray(args.links)
        ? args.links
            .map((item) => AssetLinkSchema.safeParse(item))
            .filter((r) => r.success)
            .map((r) => r.data)
        : undefined;
      const anchors = Array.isArray(args.anchors) ? args.anchors : undefined;
      const bootstrapTask =
        typeof args.bootstrapTask === 'string' && args.bootstrapTask.trim()
          ? args.bootstrapTask.trim()
          : undefined;
      const bootstrapCandidateType = bootstrapTask
        ? await resolveBootstrapCandidateType(
            ctx.vault,
            ctx.store,
            project,
            bootstrapTask,
          )
        : undefined;
      const assetTypes = await resolveAssetTypes(ctx);
      return buildCaptureSuggestions(
        {
          content,
          title,
          project,
          type: typeParse.success ? typeParse.data : undefined,
          related,
          links,
          anchors: Array.isArray(anchors)
            ? anchors.map((a) => {
                const o = a as {
                  file?: string;
                  symbol?: string;
                  kind?: string;
                  line?: number;
                };
                return {
                  file: o.file,
                  symbol: o.symbol,
                  kind: o.kind,
                  line: o.line,
                };
              })
            : undefined,
          bootstrapTask,
          bootstrapCandidateType,
        },
        { store: ctx.store, assetTypes, vault: ctx.vault },
      );
    }
    case 'kmind_capture_propose': {
      const content = String(args.content ?? '');
      const project = String(args.project ?? '').trim();
      if (!content || !project || project === 'global') {
        return {
          error: 'invalid_args',
          suggestion: 'content + project required (not global)',
        };
      }
      const title = sanitizeTitle(
        String(args.title ?? content.split('\n')[0] ?? 'untitled'),
      );
      const typeParse = KnowledgeTypeIdSchema.safeParse(
        args.type ?? 'best_practice',
      );
      const type = typeParse.success ? typeParse.data : 'best_practice';
      const related = Array.isArray(args.related)
        ? args.related.filter((x): x is string => typeof x === 'string')
        : undefined;
      const links = Array.isArray(args.links)
        ? args.links
            .map((item) => AssetLinkSchema.safeParse(item))
            .filter((r) => r.success)
            .map((r) => r.data)
        : undefined;
      const anchors = Array.isArray(args.anchors)
        ? args.anchors
            .map((a) => {
              const o = a as {
                file?: string;
                symbol?: string;
                kind?: string;
                line?: number;
                confidence?: number;
              };
              return {
                file: String(o.file ?? ''),
                symbol: o.symbol,
                kind: o.kind,
                line: o.line,
                confidence:
                  typeof o.confidence === 'number' ? o.confidence : 1,
              };
            })
            .filter((a) => a.file)
        : undefined;
      const bootstrapTask =
        typeof args.bootstrapTask === 'string' && args.bootstrapTask.trim()
          ? args.bootstrapTask.trim()
          : undefined;
      const proposal = await createCaptureProposal(ctx.vault, {
        content,
        title,
        type,
        project,
        anchors,
        related,
        links,
        bootstrapTask,
      });
      return {
        proposed: true,
        proposalId: proposal.id,
        status: proposal.status,
        writeVault: ctx.vault.root,
        note: 'Staged only — call kmind_capture_commit with proposalId to write knowledge',
      };
    }
    case 'kmind_capture_commit': {
      const proposalId = String(args.proposalId ?? '').trim();
      if (!proposalId) {
        return { error: 'invalid_args', suggestion: 'proposalId required' };
      }
      try {
        let commitCtx = ctx;
        const onProject = await loadCaptureProposal(ctx.vault, proposalId);
        if (
          !onProject &&
          ctx.personalVault &&
          ctx.personalVault.root !== ctx.vault.root
        ) {
          const onPersonal = await loadCaptureProposal(
            ctx.personalVault,
            proposalId,
          );
          if (onPersonal) commitCtx = personalWriteContext(ctx);
        }
        const result = await commitCaptureProposal(commitCtx.vault, proposalId, {
          execute: async (fields) => {
            const nested = await dispatch(
              'kmind_capture',
              {
                content: fields.content,
                title: fields.title,
                type: fields.type,
                project: fields.project,
                anchors: fields.anchors,
                related: fields.related,
                links: fields.links,
                bootstrapTask: fields.bootstrapTask,
              },
              commitCtx,
            );
            const captured = nested as {
              captured?: boolean;
              title?: string;
              compile?: { created?: number };
            };
            if (!captured.captured) {
              throw new KMindError('capture commit failed quality or write', {
                category: 'CAPTURE_ERROR',
                severity: 'medium',
                retryable: true,
                suggestion: JSON.stringify(nested).slice(0, 400),
              });
            }
            const afterAssets = await commitCtx.store.queryAssets({
              project: fields.project,
              limit: 100_000,
            });
            const newest = afterAssets
              .filter((a) => a.title === fields.title)
              .sort((a, b) => b.timestamp.localeCompare(a.timestamp))[0];
            return { assetId: newest?.id };
          },
        });
        return {
          committed: true,
          proposalId: result.proposal.id,
          assetId: result.assetId,
          status: result.proposal.status,
          writeVault: commitCtx.vault.root,
        };
      } catch (err) {
        return {
          committed: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }
    case 'kmind_capture': {
      const content = String(args.content);
      const title = sanitizeTitle(
        String(args.title ?? content.split('\n')[0] ?? 'untitled'),
      );
      const project = String(args.project ?? '').trim();
      if (!project || project === 'global') {
        return {
          captured: false,
          error: 'quality_gate',
          reasons: ['必须传明确 project（禁止缺省/global），以便按项目检索'],
          suggestion: '例如 project: "ccdp-ontology" 或 "meta-brain"',
        };
      }
      try {
        await assertProjectRecallGate(ctx.vault, ctx.store, project);
      } catch (err) {
        const gate =
          err instanceof KMindError && err.category === 'RECALL_GATE'
            ? err
            : null;
        return {
          captured: false,
          error: 'recall_gate',
          category: 'RECALL_GATE',
          reasons: [gate?.message ?? String(err)],
          suggestion:
            gate?.suggestion ?? `kmind_pack "<场景词>" project=${project}`,
        };
      }
      const typeParse = KnowledgeTypeIdSchema.safeParse(
        args.type ?? 'best_practice',
      );
      const type = typeParse.success ? typeParse.data : 'best_practice';
      const assetTypes = await resolveAssetTypes(ctx);
      let typeDef;
      try {
        typeDef = assetTypes.assertCapturable(type);
      } catch (err) {
        return {
          captured: false,
          error: 'type_gate',
          type,
          reasons: [err instanceof Error ? err.message : String(err)],
          suggestion:
            err instanceof KMindError
              ? err.suggestion
              : 'Call kmind_asset_types for enabled ids',
        };
      }
      const anchors = Array.isArray(args.anchors) ? args.anchors : undefined;
      const related = Array.isArray(args.related)
        ? args.related.filter((x): x is string => typeof x === 'string')
        : undefined;
      const rawLinks = Array.isArray(args.links)
        ? args.links
            .map((item) => AssetLinkSchema.safeParse(item))
            .filter((r) => r.success)
            .map((r) => r.data)
        : undefined;
      let incidentIds: string[] = [];
      if (args.incidentIds !== undefined) {
        if (
          !Array.isArray(args.incidentIds) ||
          args.incidentIds.some(
            (x) => typeof x !== 'string' || !KnowledgeAssetIdPattern.test(x),
          )
        ) {
          return {
            captured: false,
            error: 'invalid_args',
            suggestion: 'incident ids must be k-YYYY-MM-DD-NNN',
          };
        }
        incidentIds = [
          ...new Set(args.incidentIds as string[]),
        ];
      }
      const links =
        incidentIds.length > 0
          ? (() => {
              const out = [...(rawLinks ?? [])];
              const seen = new Set(
                out.map((l) => `${l.id}|${l.relation}`),
              );
              for (const id of incidentIds) {
                const key = `${id}|derives_from`;
                if (seen.has(key)) continue;
                seen.add(key);
                out.push({ id, relation: 'derives_from' as const });
              }
              return out;
            })()
          : rawLinks;
      // Incremental default: if project already has assets, force graph attach + depth.
      const peers = await ctx.store.queryAssets({ project, limit: 200 });
      const hubIds = peers
        .filter((a) => /总览|概览|索引|overview/i.test(a.title))
        .map((a) => a.id);
      const incremental = peers.length > 0;
      const bootstrapTaskEarly =
        typeof args.bootstrapTask === 'string' && args.bootstrapTask.trim()
          ? args.bootstrapTask.trim()
          : undefined;
      const bootstrapCandidateType = bootstrapTaskEarly
        ? await resolveBootstrapCandidateType(
            ctx.vault,
            ctx.store,
            project,
            bootstrapTaskEarly,
          )
        : undefined;
      const vaultConfig = await ctx.vault.getConfig();
      const applicability = normalizeApplicability({
        applicability: args.applicability,
        appliesTo: args.appliesTo,
        versionRange: args.versionRange,
        excluded: args.excluded,
        condition: args.condition,
      });
      const quality = assessCaptureQuality(content, type, {
        title,
        related,
        links,
        anchors: Array.isArray(anchors)
          ? anchors.map((a) => {
              const o = a as { file?: string; symbol?: string };
              return { file: o.file, symbol: o.symbol };
            })
          : undefined,
        incremental,
        hubIds,
        typeDef,
        strictTopic: vaultConfig.capture.strictTopic === true,
        hasStructuredApplicability: Boolean(applicability),
        ...(bootstrapCandidateType
          ? {
              bootstrapCandidateType,
              bootstrapTaskId: bootstrapTaskEarly,
            }
          : {}),
      });
      let overviewChildGate: {
        ok: boolean;
        reasons: string[];
        shallowIds: string[];
      } = { ok: true, reasons: [], shallowIds: [] };
      if (isOverviewTitle(title) && related && related.length > 0) {
        const resolved = new Map(peers.map((p) => [p.id, p] as const));
        for (const id of related) {
          if (!resolved.has(id)) {
            const a = await ctx.store.getAsset(id);
            if (a) resolved.set(id, a);
          }
        }
        overviewChildGate = assessOverviewChildrenDepth(
          related,
          (id: string) => resolved.get(id),
        );
      }
      const conflicts = await collectWriteConflicts(ctx.store, peers, {
        title,
        body: content,
        project,
        links,
      });
      if (!quality.ok || !overviewChildGate.ok || conflicts.length > 0) {
        const suggestReport = await buildCaptureSuggestions(
          {
            content,
            title,
            project,
            type,
            related,
            links,
            anchors: Array.isArray(anchors)
              ? anchors.map((a) => {
                  const o = a as {
                    file?: string;
                    symbol?: string;
                    kind?: string;
                    line?: number;
                  };
                  return {
                    file: o.file,
                    symbol: o.symbol,
                    kind: o.kind,
                    line: o.line,
                  };
                })
              : undefined,
          },
          { store: ctx.store, assetTypes, vault: ctx.vault },
        );
        return {
          captured: false,
          error: 'quality_gate',
          title,
          type,
          incremental,
          hubIds,
          reasons: [
            ...quality.reasons,
            ...overviewChildGate.reasons,
            ...conflicts,
          ],
          hints: quality.hints,
          suggestions: suggestReport.suggestions,
          proposedCapture: suggestReport.proposedCapture,
          suggestion:
            '先看 suggestions/proposedCapture（含 guidance/scaffold）；与人对齐后把 apply（尤其 type）回灌 kmind_capture。禁止默认 architecture_design；按类型 scaffold 写深；related/links 挂图；整理后 kmind_coverage（注意 type_mono）。',
        };
      }
      const blob = new BlobStore(ctx.vault.rawDir);
      const day = new Date().toISOString().slice(0, 10);
      const relativePath = path.join('manual', `${day}-${Date.now()}.jsonl`);
      await blob.writeRaw(
        relativePath,
        `${JSON.stringify({
          role: 'user',
          title,
          type,
          project,
          content,
          ...(anchors ? { anchors } : {}),
          ...(related?.length ? { related } : {}),
          ...(links?.length ? { links } : {}),
          ...(applicability ? { metadata: { applicability } } : {}),
          timestamp: new Date().toISOString(),
        })}\n`,
      );
      const registry = new OntologyRegistry();
      registry.load(await loadOntology(ctx.vault.ontologyDir));
      const pipeline = createPipeline(ctx.vault, {
        sqlite: ctx.store,
        registry,
        assetTypes,
      });
      const result = await pipeline.run({
        project,
        incremental: true,
        force: false,
      });
      cache.delete(`status:${ctx.vault.root}`);
      const afterAssets = await ctx.store.queryAssets({
        project,
        limit: 100_000,
      });
      const topicGuess = guessTopicFromTitle(title);
      const coverageBase = assessProjectCoverage(afterAssets, {
        project,
        codeRoot: inferCodeRootFromVault(ctx.vault.root),
        ...(topicGuess ? { topic: topicGuess } : {}),
      });
      const coverage = await attachProtocolToCoverage(
        ctx.vault,
        ctx.store,
        coverageBase,
      );
      let bootstrapMarked: string | undefined;
      let bootstrapMarkError: string | undefined;
      const bootstrapTask =
        typeof args.bootstrapTask === 'string'
          ? args.bootstrapTask.trim()
          : '';
      if (bootstrapTask && result.created > 0) {
        const newest = afterAssets
          .filter((a) => a.title === title)
          .sort((a, b) => b.timestamp.localeCompare(a.timestamp))[0];
        try {
          const repoRoot = inferCodeRootFromVault(ctx.vault.root);
          await markBootstrapProgressTask({
            vault: ctx.vault,
            project,
            repoRoot,
            taskId: bootstrapTask,
            status: 'done',
            assetId: newest?.id,
          });
          bootstrapMarked = bootstrapTask;
          // P1-7: keep FEATURE_TREE dig rows in sync without another rebuild.
          try {
            await markFeatureTreeTaskDone(
              ctx.vault.root,
              bootstrapTask,
              newest?.id,
            );
            await shardFeatureTree(ctx.vault.root);
          } catch {
            /* tree sync is best-effort; never fails a capture */
          }
        } catch (err) {
          bootstrapMarkError =
            err instanceof Error ? err.message : String(err);
        }
      }
      return {
        captured: true,
        relativePath,
        title,
        type,
        writeVault: ctx.vault.root,
        ...(applicability ? { applicability } : {}),
        compile: result,
        coverage: {
          complete: coverage.complete,
          summary: coverage.summary,
          nextActions: coverage.nextActions,
          issueCount: coverage.issues.length,
          hubs: coverage.hubs,
          shallow: coverage.shallow.slice(0, 10),
          duplicateOverviews: coverage.duplicateOverviews,
        },
        claimCompleteAllowed: coverage.claimCompleteAllowed,
        protocolViolation: coverage.protocolViolation,
        recentRecall: coverage.recentRecall,
        ...(bootstrapMarked ? { bootstrapMarked } : {}),
        ...(bootstrapMarkError ? { bootstrapMarkError } : {}),
        ...(quality.hints.length ? { hints: quality.hints } : {}),
        ...(coverage.complete
          ? {}
          : {
              warning:
                'coverage.complete=false：禁止对外宣称「知识已完整」；按 coverage.nextActions 继续深挖，勿只刷新总览。',
            }),
      };
    }
    case 'kmind_graph_query': {
      return ctx.engine.graphQuery(String(args.query ?? ''));
    }
    case 'kmind_export': {
      const format = String(args.format ?? 'tar.gz');
      const output =
        (args.output as string) ||
        path.join(
          ctx.vault.root,
          `export-${Date.now()}.${format === 'git' ? 'git' : 'tar.gz'}`,
        );
      const filter = buildExportFilter(args);
      const exporter = new Exporter(ctx.vault);
      if (format === 'git') {
        const manifest = await exporter.exportToGit(output, {
          filter,
          initGit: args.initGit === true,
        });
        return { exported: true, output, format, manifest };
      }
      await fs.mkdir(path.dirname(output), { recursive: true });
      const manifest = await exporter.exportToTarGz(output, filter);
      return { exported: true, output, format, manifest };
    }
    case 'kmind_import': {
      const input = String(args.input ?? '');
      if (!input) return { error: 'Missing input' };
      const format =
        String(args.format ?? '') ||
        (input.endsWith('.tar.gz') || input.endsWith('.tgz') ? 'tar.gz' : 'git');
      const merge = args.merge === true;
      const conflict = parseConflict(args.conflict);
      const importer = new Importer(ctx.vault);
      const result =
        format === 'git'
          ? await importer.importFromDirectory(input, { merge, conflict })
          : await importer.importFromTarGz(input, { merge, conflict });
      cache.delete(`status:${ctx.vault.root}`);
      return { imported: true, input, format, merge, conflict, result };
    }
    case 'kmind_experience_taxonomy': {
      const action = String(args.action ?? 'list');
      if (action === 'list') return loadTaxonomy(ctx.vault);
      if (action === 'add-language') {
        const language = String(args.language ?? '').trim();
        if (!language) return { error: 'language required' };
        return addLanguage(
          ctx.vault,
          language,
          args.label ? String(args.label) : undefined,
        );
      }
      if (action === 'add-industry') {
        const language = String(args.language ?? '').trim();
        const industry = String(args.industry ?? '').trim();
        if (!language || !industry) {
          return { error: 'language and industry required' };
        }
        return addIndustry(
          ctx.vault,
          language,
          industry,
          args.label ? String(args.label) : undefined,
        );
      }
      return { error: `Unknown taxonomy action: ${action}` };
    }
    case 'kmind_experience_candidate': {
      const action = String(args.action ?? 'list');
      if (action === 'list') {
        const statusRaw = args.status ? String(args.status) : undefined;
        const status =
          statusRaw === 'open' ||
          statusRaw === 'approved' ||
          statusRaw === 'rejected' ||
          statusRaw === 'merged'
            ? statusRaw
            : undefined;
        const candidates = await listExperienceCandidates(ctx.vault, {
          status,
        });
        return { count: candidates.length, candidates };
      }
      const content = String(args.content ?? '').trim();
      const language = String(args.language ?? '').trim();
      if (!content || !language) {
        return { error: 'content and language required for create' };
      }
      const typeParse = KnowledgeTypeIdSchema.safeParse(
        String(args.type ?? 'pitfall'),
      );
      const candidate = await createExperienceCandidate(ctx.vault, {
        content,
        title: String(args.title ?? content.split('\n')[0] ?? 'untitled'),
        type: typeParse.success ? typeParse.data : 'pitfall',
        language,
        industry: String(args.industry ?? GENERAL_INDUSTRY_ID),
        sourceKind: 'agent',
      });
      return { candidate };
    }
    case 'kmind_experience_review': {
      const action = String(args.action ?? '');
      const id = String(args.id ?? '').trim();
      if (!id) return { error: 'id required' };
      const deps = await experienceCaptureDeps(ctx);
      if (action === 'approve') {
        return approveExperienceCandidate(ctx.vault, deps, id);
      }
      if (action === 'reject') {
        return {
          candidate: await rejectExperienceCandidate(
            ctx.vault,
            id,
            args.notes ? String(args.notes) : undefined,
          ),
        };
      }
      if (action === 'merge') {
        const prefer = String(args.preferExistingId ?? '').trim();
        if (!prefer) return { error: 'preferExistingId required' };
        return mergeExperienceCandidate(ctx.vault, deps, id, prefer);
      }
      if (action === 'delete-candidate') {
        return deleteExperienceCandidate(ctx.vault, id);
      }
      if (action === 'delete-asset') {
        return deleteExperienceAsset(ctx.vault, ctx.store, id);
      }
      return { error: `Unknown review action: ${action}` };
    }
    case 'kmind_experience_digest': {
      return buildExperienceDigest(ctx.vault, ctx.store, {
        date: args.date ? String(args.date) : undefined,
      });
    }
    case 'kmind_experience_sync': {
      const action = String(args.action ?? 'status');
      if (action === 'status') return personalGitSyncStatus(ctx.vault);
      if (action === 'init') {
        const remote = String(args.remote ?? '').trim();
        if (!remote) return { error: 'remote required' };
        return initPersonalGitSync(ctx.vault, {
          remote,
          branch: args.branch ? String(args.branch) : undefined,
        });
      }
      if (action === 'push') return pushPersonalGitSync(ctx.vault);
      if (action === 'pull') return pullPersonalGitSync(ctx.vault);
      if (action === 'retry') return retryPersonalGitSync(ctx.vault);
      if (action === 'history') {
        return personalGitHistory(
          ctx.vault,
          typeof args.limit === 'number' ? args.limit : 20,
        );
      }
      return { error: `Unknown sync action: ${action}` };
    }
    case 'kmind_experience_capture': {
      const content = String(args.content ?? '').trim();
      const language = String(args.language ?? '').trim();
      if (!content || !language) {
        return { error: 'content and language required' };
      }
      const typeParse = KnowledgeTypeIdSchema.safeParse(
        String(args.type ?? 'pitfall'),
      );
      const deps = await experienceCaptureDeps(ctx);
      const captured = await capturePersonalExperience(ctx.vault, deps, {
        content,
        title: args.title ? String(args.title) : undefined,
        type: typeParse.success ? typeParse.data : 'pitfall',
        language,
        industry: String(args.industry ?? GENERAL_INDUSTRY_ID),
        sourceKind: 'agent',
      });
      return { ...captured, writeVault: ctx.vault.root };
    }
    case 'kmind_experience_mine': {
      const action = String(args.action ?? 'list');
      if (action === 'list') {
        return { repos: await listMineRepos(ctx.vault) };
      }
      if (action === 'register') {
        const repo = String(args.repo ?? '').trim();
        if (!repo) return { error: 'repo required' };
        return registerMineRepo(ctx.vault, repo);
      }
      if (action === 'unregister') {
        const repo = String(args.repo ?? '').trim();
        if (!repo) return { error: 'repo required' };
        return unregisterMineRepo(ctx.vault, repo);
      }
      if (action === 'run') {
        const deps = await experienceCaptureDeps(ctx);
        return runExperienceMine(ctx.vault, deps, {
          dryRun: args.dryRun === true,
          includeWorkingTree: args.includeWorkingTree !== false,
        });
      }
      return { error: `Unknown mine action: ${action}` };
    }
    case 'kmind_experience_confirm_drafts': {
      return confirmExperienceDrafts(ctx.vault, ctx.store, {
        date: args.date ? String(args.date) : undefined,
        push: typeof args.push === 'boolean' ? args.push : undefined,
      });
    }
    default:
      return { error: `Unknown tool: ${name}` };
  }
}

async function experienceCaptureDeps(ctx: HandlerContext): Promise<{
  store: SqliteStore;
  registry: OntologyRegistry;
  evolver: OntologyEvolver;
  assetTypes: AssetTypeRegistry;
}> {
  const registry = new OntologyRegistry();
  registry.load(await loadOntology(ctx.vault.ontologyDir));
  const evolver = new OntologyEvolver(ctx.vault.ontologyDir, registry);
  const assetTypes = await resolveAssetTypes(ctx);
  return { store: ctx.store, registry, evolver, assetTypes };
}

async function resolveAssetTypes(ctx: HandlerContext): Promise<AssetTypeRegistry> {
  if (ctx.assetTypes) return ctx.assetTypes;
  return createAssetTypeRegistry(ctx.vault.assetTypesDir);
}

function buildExportFilter(args: Record<string, unknown>): ExportFilter | undefined {
  const projects = toStringList(args.project);
  const types = toStringList(args.type)
    .map((t) => KnowledgeTypeIdSchema.safeParse(t))
    .filter((r): r is { success: true; data: KnowledgeType } => r.success)
    .map((r) => r.data);
  if (!projects.length && !types.length) return undefined;
  return {
    projects: projects.length ? projects : undefined,
    types: types.length ? types : undefined,
  };
}

function toStringList(v: unknown): string[] {
  if (v == null) return [];
  if (Array.isArray(v)) return v.map(String).map((s) => s.trim()).filter(Boolean);
  return String(v)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseConflict(raw: unknown): ImportConflictPolicy {
  const v = String(raw ?? 'skip');
  if (v === 'skip' || v === 'overwrite' || v === 'rename') return v;
  return 'skip';
}

/** Bounded string list from MCP args; non-strings and overflow are dropped. */
function readStringList(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim().slice(0, 400);
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
    if (out.length >= max) break;
  }
  return out;
}

function readAsOf(
  args: Record<string, unknown> | undefined,
): string | undefined | { error: string; suggestion: string } {
  if (!args || typeof args.asOf !== 'string' || !args.asOf.trim()) return undefined;
  try {
    parseAsOf(args.asOf.trim());
    return args.asOf.trim();
  } catch {
    return {
      error: 'invalid_as_of',
      suggestion: 'asOf 必须是 ISO datetime，例如 2026-12-02T00:00:00.000Z',
    };
  }
}

function textResult(
  data: unknown,
  isError = false,
): { content: Array<{ type: 'text'; text: string }>; isError?: boolean } {
  return {
    content: [{ type: 'text', text: JSON.stringify(data) }],
    ...(isError ? { isError: true } : {}),
  };
}

/** Soft topic hint from overview/detail titles (问数系统知识总览 → 问数). */
function guessTopicFromTitle(title: string): string | undefined {
  const t = title.trim();
  if (!t) return undefined;
  const m = t.match(
    /^(.{2,12}?)(?:系统)?(?:知识)?(?:总览|概览|索引|地图)/,
  );
  if (m?.[1] && m[1].length >= 2) return m[1];
  if (/总览|概览|索引/.test(t)) {
    return t.replace(/(?:系统)?(?:知识)?(?:总览|概览|索引|地图).*$/, '').trim() || undefined;
  }
  return undefined;
}
