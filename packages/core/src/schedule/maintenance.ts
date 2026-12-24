import {
  createPipeline,
  type CompileResult,
  type PipelineDeps,
} from '../compiler/pipeline.js';
import { runHealthCheck, type HealthReport } from '../health/checker.js';
import { ingestAllSessions } from '../ingest/run-ingest.js';
import { getPlatformDescriptor } from '../platforms/registry.js';
import type { Vault } from '../storage/vault.js';
import { resolveVaultEmbedder } from '../embedding/resolve.js';

export interface MaintenanceDeps extends PipelineDeps {
  /** Test hook: expand descriptor session globs against this home. */
  homedir?: string;
}

export interface PlatformMaintenanceResult {
  platform: string;
  captured: number;
  compile: Pick<
    CompileResult,
    'processed' | 'created' | 'updated' | 'skipped' | 'gated' | 'failed' | 'durationMs'
  >;
  lint: { issueCount: number; checkedAt: string };
  reindex: { assetCount: number };
  durationMs: number;
}

/**
 * Run full maintenance for one platform descriptor: ingest → compile → lint →
 * reindex. Only the named platform's session globs are pulled into raw/
 * (watermark-idempotent via the ingest engine); global capture.autoCapture is
 * intentionally not enabled here. Session dual-gate still applies during
 * compile, so raw sessions never become knowledge without config + env.
 */
export async function runPlatformMaintenance(
  vault: Vault,
  deps: MaintenanceDeps,
  platformId: string,
): Promise<PlatformMaintenanceResult> {
  const start = Date.now();
  const descriptor = await getPlatformDescriptor(platformId, {
    homedir: deps.homedir,
  });

  const report = await ingestAllSessions(vault, {
    descriptors: [descriptor],
    policy: 'draft',
    homedir: deps.homedir,
  });

  const pipeline = createPipeline(vault, {
    sqlite: deps.sqlite,
    registry: deps.registry,
    evolver: deps.evolver,
    classifier: deps.classifier,
    embedder: deps.embedder,
    // autoCapture stays per vault config — do not re-pull every platform here.
  });
  const compile = await pipeline.run({ incremental: true });

  const lintReport: HealthReport = await runHealthCheck(vault, deps.sqlite);
  await deps.sqlite.rebuildFromMarkdown(vault.knowledgeDir, {
    embedder:
      deps.embedder === undefined ? await resolveVaultEmbedder(vault) : deps.embedder,
  });
  const assetCount = await deps.sqlite.countAssets();

  return {
    platform: platformId,
    captured: report.items.length,
    compile: {
      processed: compile.processed,
      created: compile.created,
      updated: compile.updated,
      skipped: compile.skipped,
      gated: compile.gated,
      failed: compile.failed,
      durationMs: compile.durationMs,
    },
    lint: {
      issueCount: lintReport.issues.length,
      checkedAt: lintReport.checkedAt,
    },
    reindex: { assetCount },
    durationMs: Date.now() - start,
  };
}
