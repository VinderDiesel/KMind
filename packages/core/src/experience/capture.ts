import path from 'node:path';
import {
  GENERAL_INDUSTRY_ID,
  PERSONAL_EXPERIENCE_PROJECT,
  TaxonomyIdSchema,
  type AssetLink,
  type CodeAnchor,
  type KnowledgeAsset,
  type KnowledgeType,
  KMindError,
} from '@kmind/shared';
import { BlobStore } from '../storage/blob-store.js';
import type { Vault } from '../storage/vault.js';
import type { SqliteStore } from '../storage/sqlite-store.js';
import type { OntologyRegistry } from '../ontology/ontology-registry.js';
import type { OntologyEvolver } from '../ontology/ontology-evolver.js';
import type { AssetTypeRegistry } from '../asset-types/registry.js';
import {
  createPipeline,
  type CompileResult,
  type PipelineDeps,
} from '../compiler/pipeline.js';
import { assessCaptureQuality } from '../compiler/capture-quality.js';
import { collectWriteConflicts } from '../compiler/write-value.js';
import { sanitizeTitle } from '../compiler/title.js';
import { ensureLanguageIndustry } from './taxonomy.js';
import {
  isPatternTransferableType,
  patternMetadataFromContent,
} from './pattern-contract.js';

export interface CapturePersonalExperienceInput {
  content: string;
  title?: string;
  type: KnowledgeType;
  language: string;
  industry?: string;
  related?: string[];
  links?: AssetLink[];
  anchors?: CodeAnchor[];
  confidence?: number;
  sourceKind?: 'manual' | 'agent' | 'candidate' | 'git_commit' | 'git_working_tree';
}

export interface CapturePersonalExperienceDeps {
  store: SqliteStore;
  registry: OntologyRegistry;
  evolver?: OntologyEvolver;
  assetTypes: AssetTypeRegistry;
}

export interface CapturePersonalExperienceResult {
  assetId?: string;
  relativePath: string;
  language: string;
  industry: string;
  compile: CompileResult;
  asset?: KnowledgeAsset;
}

/**
 * Capture a personal experience card into the personal vault tree.
 * Forces `project=personal` and writes under knowledge/{language}/{industry}/.
 */
export async function capturePersonalExperience(
  vault: Vault,
  deps: CapturePersonalExperienceDeps,
  input: CapturePersonalExperienceInput,
): Promise<CapturePersonalExperienceResult> {
  const languageParse = TaxonomyIdSchema.safeParse(input.language);
  if (!languageParse.success) {
    throw new KMindError(`Invalid language id: ${input.language}`, {
      category: 'CAPTURE_ERROR',
      severity: 'high',
      retryable: true,
      suggestion: 'Use lowercase snake/kebab (e.g. typescript)',
    });
  }
  const industryRaw = input.industry?.trim() || GENERAL_INDUSTRY_ID;
  const industryParse = TaxonomyIdSchema.safeParse(industryRaw);
  if (!industryParse.success) {
    throw new KMindError(`Invalid industry id: ${industryRaw}`, {
      category: 'CAPTURE_ERROR',
      severity: 'high',
      retryable: true,
      suggestion: 'Use lowercase snake/kebab (e.g. general, fintech)',
    });
  }

  const language = languageParse.data;
  const industry = industryParse.data;
  await ensureLanguageIndustry(vault, language, industry);

  const title = sanitizeTitle(
    input.title ?? input.content.split('\n')[0] ?? 'untitled',
  );
  const typeDef = deps.assetTypes.assertCapturable(input.type);
  const peers = await deps.store.queryAssets({
    project: PERSONAL_EXPERIENCE_PROJECT,
    limit: 200,
  });
  const vaultConfig = await vault.getConfig();
  const quality = assessCaptureQuality(input.content, input.type, {
    title,
    related: input.related,
    links: input.links,
    anchors: input.anchors,
    incremental: peers.length > 0,
    hubIds: peers
      .filter((a) => /总览|概览|索引|overview|经验/i.test(a.title))
      .map((a) => a.id),
    typeDef,
    strictTopic: vaultConfig.capture.strictTopic === true,
    personalPattern: isPatternTransferableType(input.type),
  });
  const conflicts = await collectWriteConflicts(deps.store, peers, {
    title,
    body: input.content,
    project: PERSONAL_EXPERIENCE_PROJECT,
    links: input.links,
  });
  if (!quality.ok || conflicts.length > 0) {
    throw new KMindError(
      `quality_gate: ${[...quality.reasons, ...conflicts].join('；')}`,
      {
        category: 'CAPTURE_ERROR',
        severity: 'medium',
        retryable: true,
        suggestion:
          quality.hints[0] ??
          '补齐实现/注意/红线与「## 适用场景」「## 适用边界」「## 验证方式」；必要时先建语言/行业 hub',
      },
    );
  }

  const patternMeta = patternMetadataFromContent(input.content, input.type);

  const blob = new BlobStore(vault.rawDir);
  const day = new Date().toISOString().slice(0, 10);
  const relativePath = path.join(
    'manual',
    `experience-${day}-${Date.now()}.jsonl`,
  );
  const tags = [
    `lang:${language}`,
    `industry:${industry}`,
  ];
  await blob.writeRaw(
    relativePath,
    `${JSON.stringify({
      role: 'user',
      title,
      type: input.type,
      project: PERSONAL_EXPERIENCE_PROJECT,
      language,
      industry,
      content: input.content,
      related: input.related,
      links: input.links,
      anchors: input.anchors,
      metadata: {
        language,
        industry,
        sourceKind: input.sourceKind ?? 'manual',
        ...patternMeta,
      },
      tags,
      timestamp: new Date().toISOString(),
    })}\n`,
  );

  const pipelineDeps: PipelineDeps = {
    sqlite: deps.store,
    registry: deps.registry,
    evolver: deps.evolver,
    assetTypes: deps.assetTypes,
  };
  const pipeline = createPipeline(vault, pipelineDeps);
  const compile = await pipeline.run({
    project: PERSONAL_EXPERIENCE_PROJECT,
    force: false,
    incremental: true,
  });

  const after = await deps.store.queryAssets({
    project: PERSONAL_EXPERIENCE_PROJECT,
    limit: 100_000,
  });
  const asset = after
    .filter((a) => a.title === title)
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))[0];

  // Ensure tags + tree metadata survived compile.
  // Manual/agent captures that already passed the pattern quality gate are
  // searchable immediately (reviewed); git mine drafts stay draft until confirm.
  if (asset) {
    const sourceKind = input.sourceKind ?? 'manual';
    const promote =
      sourceKind === 'manual' ||
      sourceKind === 'agent' ||
      sourceKind === 'candidate';
    const meta = {
      ...asset.metadata,
      language,
      industry,
      sourceKind,
      ...patternMeta,
    };
    const nextTags = [
      ...new Set([...(asset.tags ?? []), ...tags]),
    ];
    const nextStatus = promote ? ('reviewed' as const) : asset.status;
    if (
      JSON.stringify(asset.metadata) !== JSON.stringify(meta) ||
      JSON.stringify(asset.tags) !== JSON.stringify(nextTags) ||
      asset.status !== nextStatus ||
      (input.confidence !== undefined && input.confidence !== asset.confidence)
    ) {
      const patched = {
        ...asset,
        status: nextStatus,
        metadata: meta,
        tags: nextTags,
        confidence: input.confidence ?? asset.confidence,
      };
      const { MarkdownStore } = await import('../storage/markdown-store.js');
      const md = new MarkdownStore(vault.knowledgeDir);
      await md.write(patched);
      await deps.store.upsertAsset(patched);
      return {
        assetId: patched.id,
        relativePath,
        language,
        industry,
        compile,
        asset: patched,
      };
    }
  }

  return {
    assetId: asset?.id,
    relativePath,
    language,
    industry,
    compile,
    asset,
  };
}
