import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createVault,
  projectVaultPath,
  PROJECT_VAULT_DIRNAME,
  SqliteStore,
  resolvePersonalVaultRoot,
  registerMineRepo,
  syncBuiltinOntology,
} from '@kmind/core';
import { KMindError } from '@kmind/shared';
import type { AppContext } from '../context.js';
import { success } from '../exit.js';
import { isInteractive, promptSelect } from '../prompt/interactive.js';
import { ensureProjectFeatureTree } from './feature-tree.js';
import { findGitRoot } from './find-git-root.js';
import { installProjectAgentContext } from './project-context.js';
import { installProjectGitHooks } from './project-hooks.js';

const BOOTSTRAP_RULES_FILENAME = 'bootstrap-rules.yaml';

/**
 * Resolve bundled templates/project-vault/bootstrap-rules.yaml.
 */
async function findBootstrapRulesTemplatePath(): Promise<string> {
  const start = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(
      start,
      '..',
      '..',
      '..',
      '..',
      'templates',
      'project-vault',
      BOOTSTRAP_RULES_FILENAME,
    ),
    path.resolve(
      start,
      '..',
      '..',
      'templates',
      'project-vault',
      BOOTSTRAP_RULES_FILENAME,
    ),
    path.resolve(
      start,
      '..',
      'templates',
      'project-vault',
      BOOTSTRAP_RULES_FILENAME,
    ),
  ];
  for (const abs of candidates) {
    try {
      await fs.access(abs);
      return abs;
    } catch {
      /* try next */
    }
  }
  throw new KMindError('bootstrap-rules template not found', {
    category: 'ADAPTER_ERROR',
    severity: 'medium',
    retryable: false,
    suggestion:
      'Ensure templates/project-vault/bootstrap-rules.yaml exists in the KMind checkout',
  });
}

/**
 * Copy bootstrap-rules.yaml into vault when missing (never overwrite).
 */
export async function ensureBootstrapRulesYaml(
  vaultRoot: string,
): Promise<{ action: 'created' | 'kept'; path: string }> {
  const dest = path.join(vaultRoot, BOOTSTRAP_RULES_FILENAME);
  try {
    await fs.access(dest);
    return { action: 'kept', path: dest };
  } catch {
    /* missing */
  }
  const template = await findBootstrapRulesTemplatePath();
  await fs.copyFile(template, dest);
  return { action: 'created', path: dest };
}

const PROJECT_VAULT_GITIGNORE = [
  '# Local-only (never commit)',
  'index.db',
  'index.db-*',
  'raw/',
  'audit/',
  'diagnostics/',
  'run/',
  'logs/',
  '.kmind-import-*/',
  '.DS_Store',
  '',
].join('\n');

export type OrganizeModeInit = 'off' | 'proposals' | 'auto';
export type IngestPolicyInit = 'off' | 'draft' | 'auto';

export interface InitOptions {
  /** Create `.kmind-knowledge/` in the git repo and wire team sharing. */
  project?: boolean;
  cwd?: string;
  /** When false (default), register repo in personal vault experience.mine.repos. */
  linkExperience?: boolean;
  /** Persist `organize.mode` on project vault config when set. */
  organizeMode?: OrganizeModeInit;
  /**
   * When true (default), interactive TTY + missing --organize asks for mode.
   * Tests can set false to skip prompts.
   */
  promptOrganize?: boolean;
  /** Injectable organize selector (tests). */
  selectOrganize?: () => Promise<OrganizeModeInit | null>;
  /** Persist `ingest` block on project vault config when set. */
  ingestPolicy?: IngestPolicyInit;
  /** Extra session sources to register (e.g. from installed platforms). */
  ingestSources?: Array<{ platform: string; glob: string; format: string }>;
}

/**
 * Initialize a vault directory (home or project-scoped).
 */
export async function cmdInit(
  ctx: AppContext,
  options: InitOptions = {},
): Promise<void> {
  if (options.project) {
    let organizeMode = options.organizeMode;
    const shouldPrompt =
      organizeMode === undefined &&
      !ctx.json &&
      options.promptOrganize !== false &&
      (options.selectOrganize !== undefined || isInteractive());
    if (shouldPrompt) {
      const pick =
        options.selectOrganize ??
        (() =>
          promptSelect<OrganizeModeInit>('项目库自动整理模式？', [
            {
              value: 'proposals',
              label: 'proposals',
              hint: '生成整理提案，人工确认（推荐）',
            },
            {
              value: 'off',
              label: 'off',
              hint: '关闭自动整理',
            },
            {
              value: 'auto',
              label: 'auto',
              hint: '自动应用整理（谨慎）',
            },
          ]));
      const chosen = await pick();
      if (chosen) organizeMode = chosen;
    }
    await initProjectVault(ctx.json, options.cwd ?? process.cwd(), {
      linkExperience: options.linkExperience !== false,
      organizeMode,
      ingestPolicy: options.ingestPolicy,
      ingestSources: options.ingestSources,
    });
    return;
  }
  await ctx.vault.init();
  await syncBuiltinOntology(ctx.vault.ontologyDir);
  await ctx.store.migrate();
  success(
    {
      ok: true,
      vaultPath: ctx.vault.root,
      message: `Initialized vault at ${ctx.vault.root}`,
    },
    ctx.json,
  );
}

async function initProjectVault(
  json: boolean,
  cwd: string,
  options: {
    linkExperience: boolean;
    organizeMode?: OrganizeModeInit;
    ingestPolicy?: IngestPolicyInit;
    ingestSources?: Array<{ platform: string; glob: string; format: string }>;
  },
): Promise<void> {
  const repoRoot = await findGitRoot(cwd);
  if (!repoRoot) {
    throw new KMindError('Not inside a git repository', {
      category: 'CONFIG_ERROR',
      severity: 'high',
      retryable: false,
      suggestion: 'Run `git init` or cd into a clone, then `kmind init --project`',
    });
  }

  const vaultPath = projectVaultPath(repoRoot);
  const vault = createVault(vaultPath);
  await vault.init();
  await syncBuiltinOntology(vault.ontologyDir);
  const projectName = path.basename(repoRoot);
  const cfg = await vault.getConfig();
  if (options.organizeMode) {
    cfg.defaultProject = projectName;
    cfg.organize = { ...cfg.organize, mode: options.organizeMode };
  } else if (!cfg.defaultProject || cfg.defaultProject === 'global') {
    cfg.defaultProject = projectName;
  }
  if (options.ingestPolicy && options.ingestPolicy !== 'off') {
    const known = new Set(
      cfg.ingest.sources.map((s) => `${s.platform}::${s.glob}`),
    );
    for (const s of options.ingestSources ?? []) {
      if (!known.has(`${s.platform}::${s.glob}`)) {
        cfg.ingest.sources.push({ platform: s.platform, glob: s.glob, format: s.format });
        known.add(`${s.platform}::${s.glob}`);
      }
    }
    cfg.ingest = {
      ...cfg.ingest,
      enabled: true,
      policy: options.ingestPolicy,
    };
  }
  await vault.saveConfig(cfg);
  const store = new SqliteStore(vault.indexPath);
  try {
    await store.migrate();
  } finally {
    store.close();
  }

  await fs.writeFile(
    path.join(vaultPath, '.gitignore'),
    PROJECT_VAULT_GITIGNORE,
    'utf8',
  );

  const featureTree = await ensureProjectFeatureTree(vaultPath);
  const bootstrapRules = await ensureBootstrapRulesYaml(vaultPath);
  const agentContext = await installProjectAgentContext(repoRoot);
  const hooks = await installProjectGitHooks(repoRoot);

  const experienceLink = options.linkExperience
    ? await linkRepoToPersonalExperienceMining(repoRoot)
  : { skipped: true, reason: 'disabled' as const };

  if (
    !json &&
    experienceLink.skipped &&
    experienceLink.reason === 'personal-vault-missing'
  ) {
    process.stdout.write(
      '[kmind] 个人经验库未初始化，已跳过登记挖掘来源。可先运行 `kmind experience init`。\n',
    );
  }

  success(
    {
      ok: true,
      mode: 'project',
      repoRoot,
      vaultPath,
      vaultDirname: PROJECT_VAULT_DIRNAME,
      featureTree,
      bootstrapRules,
      agentContext,
      hooks,
      experienceLink,
      message: `Initialized project vault at ${vaultPath}. Maintain ${path.join(PROJECT_VAULT_DIRNAME, 'FEATURE_TREE.md')} and bootstrap-rules.yaml; commit shared vault paths + AGENTS.md + .githooks/; restart AI terminals.`,
    },
    json,
  );
}

/**
 * Register project repo in personal vault mine list when personal vault exists.
 */
async function linkRepoToPersonalExperienceMining(repoRoot: string): Promise<{
  skipped: boolean;
  reason?: string;
  repos?: string[];
  added?: boolean;
}> {
  let personalRoot: string;
  try {
    personalRoot = await resolvePersonalVaultRoot();
  } catch {
    return { skipped: true, reason: 'personal-vault-unresolved' };
  }
  const personalVault = createVault(personalRoot);
  if (!(await personalVault.exists())) {
    return { skipped: true, reason: 'personal-vault-missing' };
  }
  try {
    const result = await registerMineRepo(personalVault, repoRoot);
    return { skipped: false, repos: result.repos, added: result.added };
  } catch (err) {
    return {
      skipped: true,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}
