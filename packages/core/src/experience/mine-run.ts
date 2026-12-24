import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  EXPERIENCE_MINE_REPORT_VERSION,
  ExperienceMineReportSchema,
  KMindError,
  PERSONAL_EXPERIENCE_PROJECT,
  type ExperienceMineReport,
  type GitChangeUnit,
  type KMindConfig,
} from '@kmind/shared';
import type { Vault } from '../storage/vault.js';
import type { SqliteStore } from '../storage/sqlite-store.js';
import type { OntologyRegistry } from '../ontology/ontology-registry.js';
import type { OntologyEvolver } from '../ontology/ontology-evolver.js';
import type { AssetTypeRegistry } from '../asset-types/registry.js';
import {
  createLlmClient,
  resolveLlmConfigOptional,
} from '../llm/index.js';
import { collectGitChangeUnits } from './git-miner.js';
import {
  loadExperienceMineCursor,
  lookbackSinceIso,
  saveExperienceMineCursor,
} from './mine-cursor.js';
import {
  draftFromGitChangeUnit,
  isLowSignalMineUnit,
  type MineDraftCard,
} from './mine-draft.js';
import { findNearDuplicate } from '../query/content-inventory.js';
import { reviewMinedDraft } from './auto-review.js';
import { capturePersonalExperience } from './capture.js';
import { ensureLanguageIndustry } from './taxonomy.js';

export interface ExperienceMineDeps {
  store: SqliteStore;
  registry: OntologyRegistry;
  evolver?: OntologyEvolver;
  assetTypes: AssetTypeRegistry;
}

export interface RunExperienceMineOptions {
  /** Override config.experience.mine.repos for this run. */
  repos?: string[];
  includeWorkingTree?: boolean;
  dryRun?: boolean;
}

export interface DiscoverMineReposOptions {
  /** Scan root directory (default: process.cwd()). */
  root?: string;
  /** Max directory depth below root (default: 4). */
  depth?: number;
}

const DISCOVER_SKIP_DIRNAMES = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.turbo',
  'vendor',
]);

/**
 * Find git repos under `root` that contain a project vault (`/.kmind-knowledge/config.yaml`).
 */
export async function discoverMineRepos(
  options: DiscoverMineReposOptions = {},
): Promise<string[]> {
  const root = path.resolve(options.root ?? process.cwd());
  const maxDepth = options.depth ?? 4;
  const found: string[] = [];

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    const hasGit = entries.some((e) => e.isDirectory() && e.name === '.git');
    const projectConfig = path.join(dir, '.kmind-knowledge', 'config.yaml');
    if (hasGit) {
      try {
        await fs.access(projectConfig);
        found.push(path.resolve(dir));
      } catch {
        /* not a kmind project repo */
      }
    }

    if (depth >= maxDepth) return;
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (DISCOVER_SKIP_DIRNAMES.has(entry.name)) continue;
      if (entry.name.startsWith('.') && entry.name !== '.kmind-knowledge') {
        continue;
      }
      await walk(path.join(dir, entry.name), depth + 1);
    }
  }

  await walk(root, 0);
  return [...new Set(found)].sort();
}

/**
 * Register a local git repo path into personal vault config.experience.mine.repos.
 */
export async function registerMineRepo(
  vault: Vault,
  repoPath: string,
): Promise<{ repos: string[]; added: boolean }> {
  const abs = path.resolve(repoPath);
  try {
    await fs.access(path.join(abs, '.git'));
  } catch {
    throw new KMindError(`Not a git repo: ${abs}`, {
      category: 'CONFIG_ERROR',
      severity: 'high',
      retryable: false,
      suggestion: 'Pass a directory that contains .git',
    });
  }
  const config = await vault.getConfig();
  const repos = [...(config.experience.mine.repos ?? [])];
  if (repos.includes(abs)) {
    return { repos, added: false };
  }
  repos.push(abs);
  config.experience = {
    ...config.experience,
    mine: {
      ...config.experience.mine,
      repos,
      enabled: true,
    },
  };
  await vault.saveConfig(config);
  return { repos, added: true };
}

/**
 * Remove a repo from the mine list.
 */
export async function unregisterMineRepo(
  vault: Vault,
  repoPath: string,
): Promise<{ repos: string[]; removed: boolean }> {
  const abs = path.resolve(repoPath);
  const config = await vault.getConfig();
  const before = config.experience.mine.repos ?? [];
  const repos = before.filter((r) => path.resolve(r) !== abs);
  config.experience = {
    ...config.experience,
    mine: { ...config.experience.mine, repos },
  };
  await vault.saveConfig(config);
  return { repos, removed: repos.length !== before.length };
}

/**
 * List registered mine repos from config.
 */
export async function listMineRepos(vault: Vault): Promise<string[]> {
  const config = await vault.getConfig();
  return [...(config.experience.mine.repos ?? [])];
}

/**
 * Mine registered repos: git history (30d first / cursor incremental) + working tree
 * → draft personal experience cards (LLM preferred, rules fallback).
 */
export async function runExperienceMine(
  vault: Vault,
  deps: ExperienceMineDeps,
  options: RunExperienceMineOptions = {},
): Promise<ExperienceMineReport> {
  const config = await vault.getConfig();
  const mine = config.experience.mine;
  const repos = (options.repos?.length ? options.repos : mine.repos).map((r) =>
    path.resolve(r),
  );
  const errors: string[] = [];
  const draftIds: string[] = [];
  let unitsScanned = 0;
  let draftsCreated = 0;
  let promoted = 0;
  let skipped = 0;
  let llmUsed = false;
  let llmFallback = false;

  const llm = await tryResolveLlm(config, mine.llmPreferred);
  if (mine.llmPreferred && !llm) llmFallback = true;

  const cursor = await loadExperienceMineCursor(vault);
  const existingUnitIds = await loadExistingMineUnitIds(deps.store);

  for (const repoRoot of repos) {
    try {
      await fs.access(repoRoot);
    } catch {
      errors.push(`repo missing: ${repoRoot}`);
      continue;
    }

    const entry = cursor.repos[repoRoot];
    const sinceCommitSha = entry?.lastCommitSha;
    const sinceDate = sinceCommitSha
      ? undefined
      : lookbackSinceIso(mine.lookbackDays);

    let units: GitChangeUnit[] = [];
    try {
      units = collectGitChangeUnits({
        repoRoot,
        sinceCommitSha,
        sinceDate,
        maxCommits: mine.maxCommitsPerRun,
        includeWorkingTree: options.includeWorkingTree !== false,
      });
    } catch (err) {
      errors.push(
        `${repoRoot}: ${err instanceof Error ? err.message : String(err)}`,
      );
      continue;
    }

    unitsScanned += units.length;
    // git log is newest-first; tip = first commit unit this run (or keep previous).
    const newestSha =
      units.find((u) => u.kind === 'commit')?.commitSha ?? entry?.lastCommitSha;

    for (const unit of units) {
      if (existingUnitIds.has(unit.id)) {
        skipped += 1;
        continue;
      }
      if (isLowSignalMineUnit(unit)) {
        skipped += 1;
        continue;
      }

      const draft = await draftFromGitChangeUnit(unit, {
        llm,
        assetTypes: deps.assetTypes,
        minConfidence: mine.minConfidence,
      });
      if (!draft) {
        skipped += 1;
        continue;
      }
      if (draft.decidedBy === 'llm') llmUsed = true;
      if (draft.decidedBy === 'rule') llmFallback = true;

      const peers = await deps.store.queryAssets({
        project: PERSONAL_EXPERIENCE_PROJECT,
        limit: 200,
      });
      if (
        findNearDuplicate(peers, {
          title: draft.title,
          body: draft.content,
          project: PERSONAL_EXPERIENCE_PROJECT,
        })
      ) {
        skipped += 1;
        continue;
      }

      const review = await reviewMinedDraft({
        draft,
        policy: config.experience.autoReview,
        llm,
        assetTypes: deps.assetTypes,
      });

      await ensureLanguageIndustry(vault, draft.language, draft.industry);

      if (options.dryRun) {
        if (review.promote) promoted += 1;
        else draftsCreated += 1;
        continue;
      }

      try {
        const result = await capturePersonalExperience(vault, deps, {
          content: draft.content,
          title: draft.title,
          type: draft.type,
          language: draft.language,
          industry: draft.industry,
          confidence: draft.confidence,
          sourceKind:
            unit.kind === 'commit' ? 'git_commit' : 'git_working_tree',
        });
        if (result.asset) {
          const patched = {
            ...result.asset,
            status: review.promote ? review.promoteTo : ('draft' as const),
            confidence: draft.confidence,
            metadata: {
              ...result.asset.metadata,
              language: draft.language,
              industry: draft.industry,
              sourceKind:
                unit.kind === 'commit' ? 'git_commit' : 'git_working_tree',
              mineRepo: repoRoot,
              mineCommit: unit.commitSha,
              mineUnitId: unit.id,
              decidedBy: draft.decidedBy,
              autoReview: {
                passed: review.promote,
                reasons: review.reasons,
              },
            },
          };
          const { MarkdownStore } = await import('../storage/markdown-store.js');
          const md = new MarkdownStore(vault.knowledgeDir);
          await md.write(patched);
          await deps.store.upsertAsset(patched);
          draftIds.push(patched.id);
          existingUnitIds.add(unit.id);
          if (review.promote) promoted += 1;
          else draftsCreated += 1;
        } else {
          skipped += 1;
        }
      } catch (err) {
        skipped += 1;
        errors.push(
          `${unit.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    cursor.repos[repoRoot] = {
      lastCommitSha: newestSha,
      lastMinedAt: new Date().toISOString(),
      lookbackStartedAt:
        entry?.lookbackStartedAt ?? (sinceDate || undefined),
    };
  }

  const backlog = await promotePendingMineDrafts(
    vault,
    deps,
    config.experience.autoReview,
    llm,
    options.dryRun === true,
  );
  promoted += backlog;

  if (!options.dryRun) {
    await saveExperienceMineCursor(vault, cursor);
  }

  return ExperienceMineReportSchema.parse({
    version: EXPERIENCE_MINE_REPORT_VERSION,
    ranAt: new Date().toISOString(),
    repos,
    unitsScanned,
    draftsCreated,
    promoted,
    skipped,
    llmUsed,
    llmFallback,
    errors,
    draftIds,
  });
}

/**
 * Re-judge existing mined drafts after a review job is defined.
 * New git units already handled above are skipped via their current status.
 */
async function promotePendingMineDrafts(
  vault: Vault,
  deps: ExperienceMineDeps,
  policy: KMindConfig['experience']['autoReview'],
  llm: Awaited<ReturnType<typeof tryResolveLlm>>,
  dryRun: boolean,
): Promise<number> {
  if (!policy.enabled || !policy.definedAt || !policy.rubric.trim()) return 0;
  const pending = (
    await deps.store.queryAssets({
      project: PERSONAL_EXPERIENCE_PROJECT,
      status: 'draft',
      limit: 100_000,
    })
  ).filter((asset) => typeof asset.metadata?.mineUnitId === 'string');

  let promoted = 0;
  const { MarkdownStore } = await import('../storage/markdown-store.js');
  const md = new MarkdownStore(vault.knowledgeDir);

  for (const asset of pending) {
    const decidedBy = asset.metadata?.decidedBy === 'llm' ? 'llm' : 'rule';
    const card: MineDraftCard = {
      title: asset.title,
      type: asset.type,
      content: asset.body,
      language:
        typeof asset.metadata?.language === 'string'
          ? asset.metadata.language
          : 'general',
      industry:
        typeof asset.metadata?.industry === 'string'
          ? asset.metadata.industry
          : 'general',
      confidence: asset.confidence,
      decidedBy,
    };
    const review = await reviewMinedDraft({
      draft: card,
      policy,
      llm,
      assetTypes: deps.assetTypes,
    });
    if (!review.promote) continue;
    promoted += 1;
    if (dryRun) continue;
    const next = {
      ...asset,
      status: review.promoteTo,
      metadata: {
        ...asset.metadata,
        autoReview: { passed: true, reasons: review.reasons },
      },
    };
    await md.write(next);
    await deps.store.upsertAsset(next);
  }
  return promoted;
}

async function loadExistingMineUnitIds(
  store: SqliteStore,
): Promise<Set<string>> {
  const assets = await store.queryAssets({
    project: PERSONAL_EXPERIENCE_PROJECT,
    limit: 100_000,
  });
  const ids = new Set<string>();
  for (const a of assets) {
    const unitId = a.metadata?.mineUnitId;
    if (typeof unitId === 'string' && unitId) ids.add(unitId);
  }
  return ids;
}

async function tryResolveLlm(config: KMindConfig, preferred: boolean) {
  if (!preferred) return null;
  try {
    const resolved = resolveLlmConfigOptional(config, {}, process.env);
    if (!resolved || !resolved.model) return null;
    return createLlmClient(resolved);
  } catch {
    return null;
  }
}
