import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { AssetTypeRegistry } from '../asset-types/registry.js';
import { buildBootstrapPlanForVault } from '../bootstrap/vault-plan.js';
import {
  runKnowledgeBuild,
  type KnowledgeBuildReport,
} from '../knowledge-build/pipeline.js';
import type { LlmClient } from '../llm/types.js';
import type { ResolvedLlmConfig } from '../llm/types.js';
import type { OntologyEvolver } from '../ontology/ontology-evolver.js';
import type { OntologyRegistry } from '../ontology/ontology-registry.js';
import { inferCodeRootFromVault } from '../query/anchor-fs.js';
import {
  assessCoverageWithProtocol,
  type CoverageWithProtocol,
} from '../query/coverage-with-protocol.js';
import { isAutoReviewPolicyDefined } from '../query/recall-gate.js';
import type { Vault } from '../storage/vault.js';
import type { SqliteStore } from '../storage/sqlite-store.js';
import { runEvolutionScan } from './evolution-queue.js';

export type OrganizeMode = 'off' | 'proposals' | 'auto';

export interface ProjectOrganizeDeps {
  store: SqliteStore;
  registry: OntologyRegistry;
  evolver?: OntologyEvolver;
  assetTypes: AssetTypeRegistry;
  /** Required for effective mode=auto (LLM dig + promote). */
  llm?: LlmClient | null;
  llmConfig?: Pick<ResolvedLlmConfig, 'maxInputChars' | 'maxTokens'>;
}

export interface ProjectOrganizeOptions {
  mode?: OrganizeMode;
  project?: string;
  repoRoot?: string;
  now?: Date;
}

export interface ProjectOrganizeReport {
  mode: OrganizeMode;
  effectiveMode: OrganizeMode;
  project: string;
  degradedFromAuto?: boolean;
  degradeReason?: string;
  auditPath?: string;
  evolution: { scanned: boolean; open: number; high: number };
  coverage: CoverageWithProtocol;
  bootstrap?: {
    groups: number;
    tasks: number;
    todo: number;
  };
  write?: KnowledgeBuildReport;
}

/**
 * Run scheduled project organize: evolution + coverage (+ bootstrap plan) and optional LLM build.
 * Never compiles session dumps; auto mode requires `organize.autoReview` to be wizard-defined.
 */
export async function runProjectOrganize(
  vault: Vault,
  deps: ProjectOrganizeDeps,
  options: ProjectOrganizeOptions = {},
): Promise<ProjectOrganizeReport> {
  const config = await vault.getConfig();
  const mode = options.mode ?? config.organize.mode ?? 'off';
  const project = (options.project ?? config.defaultProject).trim();
  const repoRoot =
    options.repoRoot?.trim() || inferCodeRootFromVault(vault.root);
  const now = options.now ?? new Date();

  if (mode === 'off') {
    const coverage = await assessCoverageWithProtocol(vault, deps.store, {
      project,
      now,
    });
    return {
      mode: 'off',
      effectiveMode: 'off',
      project,
      evolution: { scanned: false, open: 0, high: 0 },
      coverage,
    };
  }

  let effectiveMode: OrganizeMode = mode;
  let degradedFromAuto = false;
  let degradeReason: string | undefined;

  if (mode === 'auto' && !isAutoReviewPolicyDefined(config.organize.autoReview)) {
    effectiveMode = 'proposals';
    degradedFromAuto = true;
    degradeReason = 'organize.autoReview not defined — degraded to proposals';
  }

  const evolutionScan = await runEvolutionScan(vault, deps.store);
  const coverage = await assessCoverageWithProtocol(vault, deps.store, {
    project,
    now,
  });

  const plan = await buildBootstrapPlanForVault(vault, deps.store, {
    project,
    repoRoot,
  });
  const tasks = plan.groups.flatMap((g) => g.tasks);
  const bootstrap = {
    groups: plan.groups.length,
    tasks: tasks.length,
    todo: tasks.filter((t) => t.status !== 'done').length,
  };

  let write: KnowledgeBuildReport | undefined;
  if (effectiveMode === 'auto') {
    if (!deps.llm || !deps.llmConfig) {
      degradedFromAuto = true;
      degradeReason = 'LLM unavailable for organize auto — proposals only';
      effectiveMode = 'proposals';
    } else {
      write = await runKnowledgeBuild(
        {
          vault,
          store: deps.store,
          registry: deps.registry,
          evolver: deps.evolver,
          assetTypes: deps.assetTypes,
        },
        {
          project,
          repoRoot,
          plan,
          llm: deps.llm,
          llmConfig: deps.llmConfig,
          repair: true,
          autoReviewPolicy: config.organize.autoReview,
        },
      );
    }
  }

  const auditPath = await writeOrganizeAudit(vault, now, {
    mode,
    effectiveMode,
    project,
    repoRoot,
    degradedFromAuto,
    degradeReason,
    evolution: {
      open: evolutionScan.queue.summary.open,
      high: evolutionScan.queue.summary.high,
    },
    coverage: {
      complete: coverage.complete,
      issueCount: coverage.issues.length,
      claimCompleteAllowed: coverage.claimCompleteAllowed,
      recentRecall: coverage.recentRecall,
    },
    bootstrap,
    write: write
      ? {
          cardsCaptured: write.stats.cardsCaptured,
          tasks: write.tasks.length,
          dryRun: write.dryRun,
        }
      : undefined,
  });

  return {
    mode,
    effectiveMode,
    project,
    ...(degradedFromAuto ? { degradedFromAuto, degradeReason } : {}),
    auditPath,
    evolution: {
      scanned: true,
      open: evolutionScan.queue.summary.open,
      high: evolutionScan.queue.summary.high,
    },
    coverage,
    bootstrap,
    ...(write ? { write } : {}),
  };
}

async function writeOrganizeAudit(
  vault: Vault,
  now: Date,
  payload: Record<string, unknown>,
): Promise<string> {
  const dir = path.join(vault.auditDir, 'organize');
  await fs.mkdir(dir, { recursive: true });
  const day = now.toISOString().slice(0, 10);
  const file = path.join(dir, `${day}.json`);
  const body = {
    generatedAt: now.toISOString(),
    ...payload,
  };
  await fs.writeFile(file, `${JSON.stringify(body, null, 2)}\n`, 'utf8');
  return file;
}