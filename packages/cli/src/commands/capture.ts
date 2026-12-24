import path from 'node:path';
import {
  assertProjectRecallGate,
  assessCaptureQuality,
  assessOverviewChildrenDepth,
  collectWriteConflicts,
  assessProjectCoverage,
  attachProtocolToCoverage,
  BlobStore,
  createPipeline,
  inferCodeRootFromVault,
  isOverviewTitle,
  markBootstrapProgressTask,
  markFeatureTreeTaskDone,
  shardFeatureTree,
  normalizeApplicability,
  resolveBootstrapCandidateType,
  sanitizeTitle,
} from '@kmind/core';
import {
  AssetLinkSchema,
  CodeAnchorSchema,
  KnowledgeAssetIdPattern,
  KnowledgeTypeIdSchema,
  KMindError,
} from '@kmind/shared';
import type { AppContext } from '../context.js';
import { fail, success } from '../exit.js';

/**
 * Manually capture knowledge content into raw/ then compile.
 */
export async function cmdCapture(
  ctx: AppContext,
  content: string,
  options: {
    type?: string;
    title?: string;
    project?: string;
    /** JSON array of { file, symbol?, kind?, line? }. */
    anchors?: string;
    /** Comma-separated related asset ids. */
    related?: string;
    /** JSON array of { id, relation } typed links. */
    links?: string;
    /** Comma-separated incident asset ids -> links derives_from. */
    incident?: string;
    /** Mark DigTask done in bootstrap progress after successful capture. */
    bootstrapTask?: string;
    /** Comma-separated applicability paths -> metadata.applicability.paths. */
    appliesTo?: string;
    /** Comma-separated applicability versions -> metadata.applicability.versions. */
    versionRange?: string;
    /** Comma-separated excluded scopes -> metadata.applicability.excluded. */
    excluded?: string;
    /** Full applicability JSON (condition/paths/versions/environments/excluded). */
    applicability?: string;
  },
): Promise<void> {
  const blob = new BlobStore(ctx.vault.rawDir);
  const day = new Date().toISOString().slice(0, 10);
  const title = sanitizeTitle(
    options.title ?? content.split('\n')[0] ?? 'untitled',
  );
  const typeParse = KnowledgeTypeIdSchema.safeParse(
    options.type ?? 'best_practice',
  );
  const type = typeParse.success ? typeParse.data : 'best_practice';
  let typeDef;
  try {
    typeDef = ctx.assetTypes.assertCapturable(type);
  } catch (err) {
    fail(
      err instanceof KMindError
        ? err
        : new KMindError(String(err), {
            category: 'CAPTURE_ERROR',
            severity: 'high',
            retryable: false,
            suggestion: 'kmind_asset_types / vault asset-types',
          }),
      ctx.json,
    );
  }
  const project = (options.project ?? '').trim();
  if (!project || project === 'global') {
    fail(
      new KMindError('quality_gate: 必须传明确 --project（禁止缺省/global）', {
        category: 'CAPTURE_ERROR',
        severity: 'medium',
        retryable: true,
        suggestion: '例如 --project ccdp-ontology 或 --project meta-brain',
      }),
      ctx.json,
    );
  }
  try {
    await assertProjectRecallGate(ctx.vault, ctx.store, project);
  } catch (err) {
    fail(
      err instanceof KMindError
        ? err
        : new KMindError(String(err), {
            category: 'RECALL_GATE',
            severity: 'medium',
            retryable: true,
            suggestion: `kmind_pack "<场景词>" --project ${project}`,
          }),
      ctx.json,
    );
  }
  const anchors = parseAnchorsOption(options.anchors);
  const related = parseRelatedOption(options.related);
  const incidentIds = (() => {
    try {
      return parseIncidentOption(options.incident);
    } catch (err) {
      return fail(err, ctx.json);
    }
  })();
  const links = mergeIncidentLinks(parseLinksOption(options.links), incidentIds);
  const applicability = normalizeApplicability({
    appliesTo: options.appliesTo,
    versionRange: options.versionRange,
    excluded: options.excluded,
    applicability: options.applicability,
  });
  const peers = await ctx.store.queryAssets({ project, limit: 200 });
  const vaultConfig = await ctx.vault.getConfig();
  const bootstrapTask = options.bootstrapTask?.trim();
  const bootstrapCandidateType = bootstrapTask
    ? await resolveBootstrapCandidateType(
        ctx.vault,
        ctx.store,
        project,
        bootstrapTask,
      )
    : undefined;
  const quality = assessCaptureQuality(content, type, {
    title,
    related,
    links,
    incremental: peers.length > 0,
    hubIds: peers
      .filter((a) => /总览|概览|索引|overview/i.test(a.title))
      .map((a) => a.id),
    typeDef,
    strictTopic: vaultConfig.capture.strictTopic === true,
    hasStructuredApplicability: Boolean(applicability),
    ...(bootstrapCandidateType
      ? {
          bootstrapCandidateType,
          bootstrapTaskId: bootstrapTask,
        }
      : {}),
  });
  const gateReasons = [...quality.reasons];
  gateReasons.push(
    ...(await collectWriteConflicts(ctx.store, peers, {
      title: title ?? '',
      body: content,
      project,
      links,
    })),
  );
  if (isOverviewTitle(title) && related && related.length > 0) {
    const resolved = new Map(peers.map((p) => [p.id, p] as const));
    for (const id of related) {
      if (!resolved.has(id)) {
        const a = await ctx.store.getAsset(id);
        if (a) resolved.set(id, a);
      }
    }
    const childGate = assessOverviewChildrenDepth(related, (id) =>
      resolved.get(id),
    );
    gateReasons.push(...childGate.reasons);
  }
  if (gateReasons.length > 0) {
    fail(
      new KMindError(`quality_gate: ${gateReasons.join('；')}`, {
        category: 'CAPTURE_ERROR',
        severity: 'medium',
        retryable: true,
        suggestion:
          '一卡一事；明细写实现+注意+红线+锚点；总览须薄且 related 指向非浅子卡；整理后用 kmind coverage 验收',
      }),
      ctx.json,
    );
  }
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
      ...(related ? { related } : {}),
      ...(links ? { links } : {}),
      ...(applicability ? { metadata: { applicability } } : {}),
      timestamp: new Date().toISOString(),
    })}\n`,
  );
  const pipeline = createPipeline(ctx.vault, {
    sqlite: ctx.store,
    registry: ctx.registry,
    evolver: ctx.evolver,
    assetTypes: ctx.assetTypes,
  });
  // Incremental: only the new raw file (and changed hashes) compile; ids continue from vault max.
  const result = await pipeline.run({
    project,
    force: false,
    incremental: true,
  });
  const afterAssets = await ctx.store.queryAssets({ project, limit: 100_000 });
  const coverageBase = assessProjectCoverage(afterAssets, {
    project,
    codeRoot: inferCodeRootFromVault(ctx.vault.root),
  });
  const coverage = await attachProtocolToCoverage(
    ctx.vault,
    ctx.store,
    coverageBase,
  );

  let bootstrapMarked: string | undefined;
  if (bootstrapTask && result.created > 0) {
    const newest = afterAssets
      .filter((a) => a.title === title)
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))[0];
    try {
      await markBootstrapProgressTask({
        vault: ctx.vault,
        project,
        repoRoot: inferCodeRootFromVault(ctx.vault.root),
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
        /* tree sync is best-effort */
      }
    } catch {
      /* mark is best-effort — capture success stands */
    }
  }

  success(
    {
      relativePath,
      title,
      type,
      anchors: anchors ?? [],
      related: related ?? [],
      links: links ?? [],
      ...(applicability ? { applicability } : {}),
      compile: result,
      coverage: {
        complete: coverage.complete,
        summary: coverage.summary,
        nextActions: coverage.nextActions,
        issueCount: coverage.issues.length,
      },
      claimCompleteAllowed: coverage.claimCompleteAllowed,
      protocolViolation: coverage.protocolViolation,
      recentRecall: coverage.recentRecall,
      ...(bootstrapMarked ? { bootstrapMarked } : {}),
      ...(quality.hints.length ? { hints: quality.hints } : {}),
      ...(bootstrapCandidateType
        ? { bootstrapCandidateType }
        : {}),
    },
    ctx.json,
  );
}

/** Parse `--links` JSON for capture / capture-propose. */
export function parseLinksOption(raw?: string) {
  if (!raw?.trim()) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return undefined;
    const out = [];
    for (const item of parsed) {
      const a = AssetLinkSchema.safeParse(item);
      if (a.success) out.push(a.data);
    }
    return out.length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}

/** Parse `--incident` comma/space-separated incident asset ids. */
export function parseIncidentOption(raw?: string): string[] | undefined {
  if (!raw?.trim()) return undefined;
  const ids = raw
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (ids.length === 0) return undefined;
  const invalid = ids.filter((id) => !KnowledgeAssetIdPattern.test(id));
  if (invalid.length > 0) {
    throw new KMindError(`invalid incident ids: ${invalid.join(', ')}`, {
      category: 'CAPTURE_ERROR',
      severity: 'medium',
      retryable: true,
      suggestion: 'incident ids must be k-YYYY-MM-DD-NNN',
    });
  }
  return [...new Set(ids)];
}

/** Merge incident ids as derives_from links, deduplicated by id+relation. */
export function mergeIncidentLinks<T extends { id: string; relation: string }>(
  base: T[] | undefined,
  incidentIds: string[] | undefined,
): T[] | undefined {
  if (!incidentIds || incidentIds.length === 0) return base;
  const out: T[] = [...(base ?? [])];
  const seen = new Set(out.map((l) => `${l.id}|${l.relation}`));
  for (const id of incidentIds) {
    const key = `${id}|derives_from`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id, relation: 'derives_from' } as T);
  }
  return out;
}

/** Parse `--related` comma/space-separated asset ids. */
export function parseRelatedOption(raw?: string): string[] | undefined {
  if (!raw?.trim()) return undefined;
  const ids = raw
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter((s) => KnowledgeAssetIdPattern.test(s));
  return ids.length > 0 ? [...new Set(ids)] : undefined;
}

/** Parse `--anchors` JSON array of CodeAnchor. */
export function parseAnchorsOption(raw?: string) {
  if (!raw?.trim()) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return undefined;
    const out = [];
    for (const item of parsed) {
      const a = CodeAnchorSchema.safeParse(item);
      if (a.success) out.push(a.data);
    }
    return out.length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}
