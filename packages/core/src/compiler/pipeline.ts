import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Vault } from '../storage/vault.js';
import { BlobStore } from '../storage/blob-store.js';
import { MarkdownStore } from '../storage/markdown-store.js';
import type { SqliteStore } from '../storage/sqlite-store.js';
import { CaptureStage } from './capture.js';
import { HeuristicClassifier, type Classifier } from './classifier.js';
import {
  extractCodeAnchors,
  withCodeAnchorsMetadata,
} from './code-anchors.js';
import { OntologyMapper } from './ontology-mapper.js';
import {
  GraphBuilder,
  knowledgeIdDayPrefix,
  nextKnowledgeId,
  parseKnowledgeIdSeq,
} from './graph-builder.js';

import type { Embedder } from './embedder.js';
import { createEmbedder } from '../embedding/resolve.js';
import { indexAssetVectors } from '../embedding/index-vectors.js';
import { collectWriteConflicts } from './write-value.js';
import {
  isPatternTransferableType,
  patternMetadataFromContent,
} from '../experience/pattern-contract.js';
import type { OntologyRegistry } from '../ontology/ontology-registry.js';
import type { OntologyEvolver } from '../ontology/ontology-evolver.js';
import type { AssetTypeRegistry } from '../asset-types/registry.js';
import { DiagnosticCollector } from '../observability/diagnostic-collector.js';
import { traceLifecycle } from '../observability/trace.js';
import { ingestAllSessions } from '../ingest/run-ingest.js';
import { loadPlatformRegistry } from '../platforms/registry.js';
import { assessCaptureQuality } from './capture-quality.js';
import { sanitizeTitle } from './title.js';

/**
 * Sessions become knowledge only with config.compileSessions AND
 * env KMIND_COMPILE_SESSIONS=1. Accidental compile/hook must never pollute.
 */
export function isSessionCompileAllowed(compileSessions: boolean): boolean {
  return compileSessions && process.env.KMIND_COMPILE_SESSIONS === '1';
}

function isSessionRawPath(relativePath: string): boolean {
  const norm = relativePath.replace(/\\/g, '/');
  return norm.startsWith('sessions/') || norm.includes('/sessions/');
}

export interface CompileOptions {
  incremental?: boolean;
  dryRun?: boolean;
  project?: string;
  force?: boolean;
  /** Override vault `capture.minConfidence` for this run. */
  minConfidence?: number;
}

export interface CompileResult {
  processed: number;
  created: number;
  updated: number;
  skipped: number;
  /** Raw kept pending because classify confidence was below the gate. */
  gated: number;
  failed: Array<{ path: string; error: string }>;
  durationMs: number;
  diagnosticsMarkdown: string;
}

export interface PipelineDeps {
  sqlite: SqliteStore;
  registry: OntologyRegistry;
  evolver?: OntologyEvolver;
  /** ADR-001 asset type registry (templates / gates / classifyPatterns). */
  assetTypes?: AssetTypeRegistry;
  classifier?: Classifier;
  /** Omit to use `config.embedding`; `null` skips the vector step. */
  embedder?: Embedder | null;
  /** Test hook: expand descriptor session globs against this home. */
  homedir?: string;
}

export interface CompilePipeline {
  run(options?: CompileOptions): Promise<CompileResult>;
  resume(): Promise<CompileResult>;
  getDiagnostics(): DiagnosticCollector;
}

/**
 * Create the S1–S7 compile pipeline.
 */
export function createPipeline(vault: Vault, deps: PipelineDeps): CompilePipeline {
  return new PipelineImpl(vault, deps);
}

class PipelineImpl implements CompilePipeline {
  private readonly diagnostics = new DiagnosticCollector();
  private seq = 1;

  constructor(
    private readonly vault: Vault,
    private readonly deps: PipelineDeps,
  ) {}

  getDiagnostics(): DiagnosticCollector {
    return this.diagnostics;
  }

  async resume(): Promise<CompileResult> {
    return this.run({ incremental: true, force: false });
  }

  async run(options: CompileOptions = {}): Promise<CompileResult> {
    const start = Date.now();
    const incremental = options.incremental ?? true;
    const project = options.project ?? 'global';
    const result: CompileResult = {
      processed: 0,
      created: 0,
      updated: 0,
      skipped: 0,
      gated: 0,
      failed: [],
      durationMs: 0,
      diagnosticsMarkdown: '',
    };

    this.diagnostics.clear();
    const blob = new BlobStore(this.vault.rawDir);
    const markdown = new MarkdownStore(this.vault.knowledgeDir);
    const capture = new CaptureStage(this.vault.rawDir);
    const assetTypes = this.deps.assetTypes;
    const classifier =
      this.deps.classifier ?? new HeuristicClassifier(assetTypes);
    const mapper = new OntologyMapper(this.deps.registry, this.deps.evolver);
    const graph = new GraphBuilder(this.deps.sqlite);
    this.seq = await nextSeqForToday(this.deps.sqlite, new Date());

    const vaultConfig = await this.vault.getConfig();
    const embedder =
      this.deps.embedder === undefined
        ? createEmbedder(vaultConfig.embedding)
        : this.deps.embedder;
    const minConfidence =
      options.minConfidence ?? vaultConfig.capture.minConfidence;
    const sessionMinConfidence = vaultConfig.capture.sessionMinConfidence;
    const compileSessions = vaultConfig.capture.compileSessions;
    const autoCapture = vaultConfig.capture.autoCapture;
    const requireQualityGate = vaultConfig.capture.requireQualityGate ?? true;
    const requireProject = vaultConfig.capture.requireProject ?? true;
    const allowSessions = isSessionCompileAllowed(compileSessions);

    // Optional descriptor capture into raw/ only (compile still gated below).
    if (autoCapture) {
      try {
        const descriptors = await loadPlatformRegistry({
          homedir: this.deps.homedir,
        });
        await ingestAllSessions(this.vault, {
          descriptors,
          policy: 'draft',
          homedir: this.deps.homedir,
        });
      } catch (err) {
        this.diagnostics.add({
          category: 'CAPTURE_ERROR',
          severity: 'medium',
          message: `Descriptor session ingest failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
          suggestion: 'Check platform descriptors / session paths; compile continues with existing raw',
        });
      }
    }

    await this.deps.sqlite.setCompileState('capture');
    const rawFiles = await capture.listRawFiles();

    for (const absPath of rawFiles) {
      result.processed += 1;
      const relativePath = path.relative(this.vault.rawDir, absPath);
      try {
        const isSessionRaw = isSessionRawPath(relativePath);
        // Root lock: sessions never become knowledge without double consent.
        if (isSessionRaw && !allowSessions) {
          result.skipped += 1;
          continue;
        }

        const content = await fs.readFile(absPath, 'utf8');
        const hash = blob.hash(content);
        const existing = await this.deps.sqlite.getRawHash(relativePath);
        if (
          incremental &&
          !options.force &&
          existing?.hash === hash &&
          existing.status === 'compiled'
        ) {
          result.skipped += 1;
          continue;
        }

        await this.deps.sqlite.setCompileState('extract', relativePath);
        const candidate = await capture.readRawAsCandidate(absPath);
        traceLifecycle(relativePath, 'capture', { relativePath });

        await this.deps.sqlite.setCompileState('classify', relativePath);
        const classified = await classifier.classify(candidate);
        const isManual =
          relativePath.includes('manual') || Boolean(candidate.typeHint);
        const gate =
          isSessionRaw && !isManual ? sessionMinConfidence : minConfidence;
        // Hard gate: keep low-confidence adapter/session raw in pending.
        if (!isManual && classified.confidence < gate) {
          result.gated += 1;
          await this.deps.sqlite.setRawHash(relativePath, hash, 'pending');
          this.diagnostics.add({
            category: 'CLASSIFY_ERROR',
            severity: 'medium',
            message: `Gated: confidence ${classified.confidence.toFixed(2)} < ${gate} for ${relativePath}`,
            path: relativePath,
            suggestion:
              'Use kmind capture with title/type/project. Do not compile sessions.',
          });
          continue;
        }
        if (classified.confidence < minConfidence) {
          this.diagnostics.add({
            category: 'CLASSIFY_ERROR',
            severity: 'low',
            message: `Low confidence (${classified.confidence}) for ${relativePath} (manual bypass)`,
            path: relativePath,
            suggestion: 'Review classification or provide a clearer type',
          });
        }

        const cleanTitle = sanitizeTitle(candidate.title || path.basename(relativePath));
        const assetProject = candidate.projectHint ?? project ?? 'global';

        if (isManual && requireProject && (!assetProject || assetProject === 'global')) {
          result.gated += 1;
          await this.deps.sqlite.setRawHash(relativePath, hash, 'pending');
          this.diagnostics.add({
            category: 'CAPTURE_ERROR',
            severity: 'high',
            message: `Gated: project required (got "${assetProject}") for ${relativePath}`,
            path: relativePath,
            suggestion: 'Pass an explicit project (e.g. ccdp-ontology / meta-brain), not global',
          });
          continue;
        }

        if (assetTypes && !assetTypes.isCapturable(classified.type)) {
          result.gated += 1;
          await this.deps.sqlite.setRawHash(relativePath, hash, 'pending');
          this.diagnostics.add({
            category: 'CAPTURE_ERROR',
            severity: 'high',
            message: `Asset type not capturable: ${classified.type}`,
            path: relativePath,
            suggestion:
              'Use an enabled type from kmind_asset_types, or re-enable in vault/asset-types',
          });
          continue;
        }

        if (isManual && requireQualityGate) {
          const peers = await this.deps.sqlite.queryAssets({
            project: assetProject,
            limit: 200,
          });
          const hubIds = peers
            .filter((a) => /总览|概览|索引|overview/i.test(a.title))
            .map((a) => a.id);
          const quality = assessCaptureQuality(
            candidate.content,
            classified.type,
            {
              title: cleanTitle,
              related: candidate.relatedHint,
              links: candidate.linksHint,
              anchors: candidate.anchorsHint,
              incremental: peers.length > 0,
              hubIds,
              typeDef: assetTypes?.get(classified.type),
              strictTopic: vaultConfig.capture.strictTopic === true,
              hasStructuredApplicability: Boolean(
                candidate.metadataHint?.applicability &&
                  typeof candidate.metadataHint.applicability === 'object',
              ),
            },
          );
          const updatingId =
            existing?.assetId ??
            (await this.deps.sqlite.findAssetIdByRawPath(relativePath));
          const conflicts = await collectWriteConflicts(this.deps.sqlite, peers, {
            title: cleanTitle,
            body: candidate.content,
            project: assetProject,
            links: candidate.linksHint,
            ...(updatingId ? { ignoreId: updatingId } : {}),
          });
          if (!quality.ok || conflicts.length > 0) {
            result.gated += 1;
            await this.deps.sqlite.setRawHash(relativePath, hash, 'pending');
            this.diagnostics.add({
              category: 'CAPTURE_ERROR',
              severity: 'high',
              message: `Quality gate: ${[...quality.reasons, ...conflicts].join('; ')}`,
              path: relativePath,
              suggestion:
                quality.hints[0] ??
                '增量写深：锚点+实现/注意/红线；related 挂总览；勿目录空文',
            });
            continue;
          }
        }

        await this.deps.sqlite.setCompileState('ontology', relativePath);
        const mapped = mapper.map(classified);
        if (mapped.proposal && this.deps.evolver) {
          await this.deps.evolver.saveProposal(mapped.proposal);
          this.diagnostics.add({
            category: 'ONTOLOGY_ERROR',
            severity: 'low',
            message: `Ontology proposal ${mapped.proposal.id} saved for review`,
            suggestion: 'Review ontology/proposals and apply if appropriate',
          });
        }

        const now = new Date();
        // Stable id: same raw path always updates the same asset (no ID churn).
        const existingId =
          existing?.assetId ??
          (await this.deps.sqlite.findAssetIdByRawPath(relativePath));
        const id = existingId ?? nextKnowledgeId(now, this.seq++);
        const body = formatBody(candidate.content, mapped.context, {
          preferRawBody: isManual,
        });
        // Structure citations only — never ingest explore dumps as body.
        const anchors = extractCodeAnchors(body, candidate.anchorsHint);
        const asset = graph.build({
          id,
          title: cleanTitle || id,
          project: assetProject,
          body,
          mapped,
          rawPath: relativePath,
          terminal: relativePath.includes('manual') ? 'manual' : 'claude-code',
          timestamp: now.toISOString(),
          metadata: withCodeAnchorsMetadata(
            {
              ...(candidate.metadataHint ?? {}),
              ...(isPatternTransferableType(classified.type)
                ? patternMetadataFromContent(body)
                : {}),
            },
            anchors,
          ),
          related: candidate.relatedHint,
          links: candidate.linksHint,
        });

        const validation = this.deps.registry.validate(asset);
        if (!validation.valid) {
          asset.status = 'draft';
          this.diagnostics.add({
            category: 'ONTOLOGY_ERROR',
            severity: 'medium',
            message: validation.errors.join('; '),
            path: relativePath,
          });
        }

        if (options.dryRun) {
          result.created += 1;
          continue;
        }

        await this.deps.sqlite.setCompileState('graph', relativePath);
        await markdown.write(asset);
        await graph.persist(asset);
        traceLifecycle(asset.id, 'graph');

        await this.deps.sqlite.setCompileState('embed', relativePath);
        if (embedder) {
          const vec = await indexAssetVectors(this.deps.sqlite, embedder, [asset]);
          if (vec.failed > 0) {
            this.diagnostics.add({
              category: 'INDEX_ERROR',
              severity: 'low',
              message: `Embedding pending for ${asset.id}: ${vec.error ?? 'embedder error'}`,
              suggestion: 'Run `kmind reindex` when the embedder is available',
            });
          } else {
            traceLifecycle(asset.id, 'embed');
          }
        }

        await this.deps.sqlite.setCompileState('index', relativePath);
        await this.deps.sqlite.setRawHash(
          relativePath,
          hash,
          'compiled',
          asset.id,
        );
        traceLifecycle(asset.id, 'index');
        if (existingId) result.updated += 1;
        else result.created += 1;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        result.failed.push({ path: relativePath, error: message });
        await this.deps.sqlite.setRawHash(relativePath, 'unknown', 'failed');
      }
    }

    result.durationMs = Date.now() - start;
    result.diagnosticsMarkdown = this.diagnostics.toMarkdown();
    return result;
  }
}

function formatBody(
  content: string,
  context: { problem: string; decision: string; rationale: string },
  options?: { preferRawBody?: boolean },
): string {
  const trimmed = content.trim();
  // Manual captures already carry the full note; keep it intact.
  if (options?.preferRawBody && trimmed.length > 0) {
    return trimmed;
  }
  return [
    '## 背景',
    '',
    context.problem || trimmed.slice(0, 500),
    '',
    '## 决策',
    '',
    context.decision,
    '',
    '## 权衡',
    '',
    context.rationale,
  ].join('\n');
}

/**
 * Continue daily knowledge id sequence from existing assets (avoid overwriting).
 * Understands both `k-YYYY-MM-DD-NNN` and `k-YYYY-MM-DD-NNN-<4hex>`.
 */
async function nextSeqForToday(store: SqliteStore, date: Date): Promise<number> {
  const prefix = knowledgeIdDayPrefix(date);
  const assets = await store.queryAssets({ limit: 100_000 });
  let max = 0;
  for (const asset of assets) {
    const n = parseKnowledgeIdSeq(asset.id, prefix);
    if (n !== null) max = Math.max(max, n);
  }
  return max + 1;
}

