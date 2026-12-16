import {
  addIndustry,
  addLanguage,
  approveExperienceCandidate,
  buildExperienceDigest,
  capturePersonalExperience,
  confirmExperienceDrafts,
  createExperienceCandidate,
  deleteExperienceAsset,
  deleteExperienceCandidate,
  ensureTaxonomy,
  initPersonalGitSync,
  listExperienceCandidates,
  listMineRepos,
  loadExperienceDigest,
  loadTaxonomy,
  mergeExperienceCandidate,
  migratePersonalExperienceLayout,
  personalGitHistory,
  personalGitSyncStatus,
  pullPersonalGitSync,
  pushPersonalGitSync,
  registerMineRepo,
  discoverMineRepos,
  rejectExperienceCandidate,
  renderExperienceDigestMarkdown,
  resolvePersonalVaultRoot,
  retryPersonalGitSync,
  runExperienceMine,
  unregisterMineRepo,
} from '@kmind/core';
import {
  GENERAL_INDUSTRY_ID,
  KnowledgeTypeIdSchema,
  KMindError,
  PERSONAL_EXPERIENCE_PROJECT,
} from '@kmind/shared';
import type { AppContext } from '../context.js';
import { resolveContext } from '../context.js';
import { success } from '../exit.js';
import {
  runExperienceOnboardWizard,
  type ExperienceOnboardOptions,
  type ExperienceOnboardResult,
} from './experience-onboard.js';

/**
 * Force personal vault context for experience commands.
 */
export async function resolveExperienceContext(options: {
  vault?: string;
  json?: boolean;
}): Promise<AppContext> {
  return resolveContext({
    vault: options.vault,
    json: options.json,
    allowMissing: true,
    personal: options.vault ? undefined : true,
  });
}

/**
 * Initialize personal experience vault (taxonomy + dirs).
 * On TTY (non-json), offers a skippable first-run config wizard.
 */
export async function cmdExperienceInit(
  ctx: AppContext,
  onboard: ExperienceOnboardOptions = {},
): Promise<void> {
  await ctx.vault.init();
  const taxonomy = await ensureTaxonomy(ctx.vault);
  const setup = await runExperienceOnboardWizard(ctx, onboard);
  const root = ctx.vault.root;
  success(
    {
      vaultPath: root,
      vaultScope: 'personal',
      taxonomyLanguages: taxonomy.languages.length,
      project: PERSONAL_EXPERIENCE_PROJECT,
      setup,
      next: 'kmind experience sync init --remote <url>',
    },
    ctx.json,
  );
}

/**
 * Capture directly into personal experience tree.
 */
export async function cmdExperienceCapture(
  ctx: AppContext,
  content: string,
  options: {
    language: string;
    industry?: string;
    type?: string;
    title?: string;
  },
): Promise<void> {
  const typeParse = KnowledgeTypeIdSchema.safeParse(
    options.type ?? 'pitfall',
  );
  const type = typeParse.success ? typeParse.data : 'pitfall';
  const result = await capturePersonalExperience(
    ctx.vault,
    {
      store: ctx.store,
      registry: ctx.registry,
      evolver: ctx.evolver,
      assetTypes: ctx.assetTypes,
    },
    {
      content,
      title: options.title,
      type,
      language: options.language,
      industry: options.industry || GENERAL_INDUSTRY_ID,
      sourceKind: 'manual',
    },
  );
  success(
    {
      assetId: result.assetId,
      language: result.language,
      industry: result.industry,
      path: result.asset
        ? `${result.language}/${result.industry}/${result.assetId}.md`
        : undefined,
      compile: result.compile,
    },
    ctx.json,
  );
}

/**
 * Stage a candidate for later review.
 */
export async function cmdExperienceCandidateCreate(
  ctx: AppContext,
  content: string,
  options: {
    language: string;
    industry?: string;
    type?: string;
    title?: string;
  },
): Promise<void> {
  const typeParse = KnowledgeTypeIdSchema.safeParse(
    options.type ?? 'pitfall',
  );
  const candidate = await createExperienceCandidate(ctx.vault, {
    content,
    title: options.title ?? content.split('\n')[0] ?? 'untitled',
    type: typeParse.success ? typeParse.data : 'pitfall',
    language: options.language,
    industry: options.industry,
    sourceKind: 'manual',
  });
  success({ candidate }, ctx.json);
}

/**
 * List experience candidates.
 */
export async function cmdExperienceCandidateList(
  ctx: AppContext,
  options: { status?: string } = {},
): Promise<void> {
  const status =
    options.status === 'open' ||
    options.status === 'approved' ||
    options.status === 'rejected' ||
    options.status === 'merged'
      ? options.status
      : undefined;
  const candidates = await listExperienceCandidates(ctx.vault, { status });
  success({ count: candidates.length, candidates }, ctx.json);
}

/**
 * Review actions: approve / reject / merge / delete candidate.
 */
export async function cmdExperienceReview(
  ctx: AppContext,
  action: 'approve' | 'reject' | 'merge' | 'delete-candidate' | 'delete-asset',
  options: {
    id: string;
    preferExistingId?: string;
    notes?: string;
  },
): Promise<void> {
  const deps = {
    store: ctx.store,
    registry: ctx.registry,
    evolver: ctx.evolver,
    assetTypes: ctx.assetTypes,
  };
  if (action === 'approve') {
    const result = await approveExperienceCandidate(
      ctx.vault,
      deps,
      options.id,
    );
    success(result, ctx.json);
    return;
  }
  if (action === 'reject') {
    const candidate = await rejectExperienceCandidate(
      ctx.vault,
      options.id,
      options.notes,
    );
    success({ candidate }, ctx.json);
    return;
  }
  if (action === 'merge') {
    if (!options.preferExistingId) {
      throw new KMindError('merge requires --prefer-existing <assetId>', {
        category: 'CONFIG_ERROR',
        severity: 'medium',
        retryable: true,
        suggestion: 'Pass --prefer-existing k-…',
      });
    }
    const result = await mergeExperienceCandidate(
      ctx.vault,
      deps,
      options.id,
      options.preferExistingId,
    );
    success(result, ctx.json);
    return;
  }
  if (action === 'delete-candidate') {
    const result = await deleteExperienceCandidate(ctx.vault, options.id);
    success(result, ctx.json);
    return;
  }
  const result = await deleteExperienceAsset(
    ctx.vault,
    ctx.store,
    options.id,
  );
  success(result, ctx.json);
}

/**
 * Build or show daily digest.
 */
export async function cmdExperienceDigest(
  ctx: AppContext,
  options: { date?: string; show?: boolean } = {},
): Promise<void> {
  const digest = await buildExperienceDigest(ctx.vault, ctx.store, {
    date: options.date,
  });
  if (ctx.json) {
    success(digest, true);
    return;
  }
  if (options.show) {
    const loaded = await loadExperienceDigest(ctx.vault, digest.date);
    process.stdout.write(
      renderExperienceDigestMarkdown(loaded ?? digest) + '\n',
    );
    return;
  }
  success(
    {
      date: digest.date,
      path: `audit/experience-digests/${digest.date}.md`,
      summary: digest.summary,
    },
    false,
  );
}

/**
 * Taxonomy list / add-language / add-industry.
 */
export async function cmdExperienceTaxonomy(
  ctx: AppContext,
  action: 'list' | 'add-language' | 'add-industry',
  options: {
    language?: string;
    industry?: string;
    label?: string;
  } = {},
): Promise<void> {
  if (action === 'list') {
    const taxonomy = await loadTaxonomy(ctx.vault);
    success(taxonomy, ctx.json);
    return;
  }
  if (action === 'add-language') {
    if (!options.language) {
      throw new KMindError('--language required', {
        category: 'CONFIG_ERROR',
        severity: 'medium',
        retryable: true,
        suggestion: '--language typescript',
      });
    }
    const taxonomy = await addLanguage(
      ctx.vault,
      options.language,
      options.label,
    );
    success(taxonomy, ctx.json);
    return;
  }
  if (!options.language || !options.industry) {
    throw new KMindError('--language and --industry required', {
      category: 'CONFIG_ERROR',
      severity: 'medium',
      retryable: true,
      suggestion: '--language typescript --industry fintech',
    });
  }
  const taxonomy = await addIndustry(
    ctx.vault,
    options.language,
    options.industry,
    options.label,
  );
  success(taxonomy, ctx.json);
}

/**
 * Git sync subcommands.
 */
export async function cmdExperienceSync(
  ctx: AppContext,
  action: 'init' | 'push' | 'pull' | 'status' | 'retry' | 'history',
  options: {
    remote?: string;
    branch?: string;
    limit?: number;
    onboard?: ExperienceOnboardOptions;
  } = {},
): Promise<void> {
  if (action === 'init') {
    if (!options.remote) {
      throw new KMindError('--remote required', {
        category: 'CONFIG_ERROR',
        severity: 'high',
        retryable: true,
        suggestion: '--remote git@github.com:user/kmind-personal.git',
      });
    }
    const result = await initPersonalGitSync(ctx.vault, {
      remote: options.remote,
      branch: options.branch,
    });
    const setup: ExperienceOnboardResult = await runExperienceOnboardWizard(
      ctx,
      options.onboard ?? {},
    );
    success({ ...result, setup }, ctx.json);
    return;
  }
  if (action === 'push') {
    success(await pushPersonalGitSync(ctx.vault), ctx.json);
    return;
  }
  if (action === 'pull') {
    success(await pullPersonalGitSync(ctx.vault), ctx.json);
    return;
  }
  if (action === 'retry') {
    success(await retryPersonalGitSync(ctx.vault), ctx.json);
    return;
  }
  if (action === 'history') {
    success(personalGitHistory(ctx.vault, options.limit ?? 20), ctx.json);
    return;
  }
  success(await personalGitSyncStatus(ctx.vault), ctx.json);
}

/**
 * Migrate flat personal cards into language/industry trees.
 */
export async function cmdExperienceMigrateLayout(
  ctx: AppContext,
): Promise<void> {
  const result = await migratePersonalExperienceLayout(ctx.vault, ctx.store);
  success(result, ctx.json);
}

/**
 * Print resolved personal vault path (diagnostics).
 */
export async function cmdExperienceWhere(
  ctx: AppContext,
): Promise<void> {
  success(
    {
      vaultPath: ctx.vault.root,
      resolvedPersonalDefault: await resolvePersonalVaultRoot(),
      vaultScope: ctx.vaultScope,
    },
    ctx.json,
  );
}

/**
 * Mine git repos: register / unregister / list / run.
 */
/**
 * Discover git repos with project vaults; optional register into mine.repos.
 */
export async function cmdExperienceMineDiscover(
  ctx: AppContext,
  options: { root?: string; depth?: number; register?: boolean },
): Promise<void> {
  const repos = await discoverMineRepos({
    root: options.root,
    depth: options.depth,
  });
  if (!options.register) {
    success({ repos, dryRun: true }, ctx.json);
    return;
  }
  const registered: Array<{ repo: string; added: boolean }> = [];
  for (const repo of repos) {
    registered.push({ repo, ...(await registerMineRepo(ctx.vault, repo)) });
  }
  success({ repos, registered }, ctx.json);
}

export async function cmdExperienceMine(
  ctx: AppContext,
  action: 'register' | 'unregister' | 'list' | 'run',
  options: {
    repo?: string;
    dryRun?: boolean;
    noWorkingTree?: boolean;
  } = {},
): Promise<void> {
  if (action === 'list') {
    success({ repos: await listMineRepos(ctx.vault) }, ctx.json);
    return;
  }
  if (action === 'register') {
    if (!options.repo) {
      throw new KMindError('--repo required', {
        category: 'CONFIG_ERROR',
        severity: 'high',
        retryable: true,
        suggestion: 'kmind experience mine register --repo /path/to/project',
      });
    }
    success(await registerMineRepo(ctx.vault, options.repo), ctx.json);
    return;
  }
  if (action === 'unregister') {
    if (!options.repo) {
      throw new KMindError('--repo required', {
        category: 'CONFIG_ERROR',
        severity: 'high',
        retryable: true,
        suggestion: 'kmind experience mine unregister --repo /path/to/project',
      });
    }
    success(await unregisterMineRepo(ctx.vault, options.repo), ctx.json);
    return;
  }

  const report = await runExperienceMine(
    ctx.vault,
    {
      store: ctx.store,
      registry: ctx.registry,
      evolver: ctx.evolver,
      assetTypes: ctx.assetTypes,
    },
    {
      dryRun: options.dryRun === true,
      includeWorkingTree: options.noWorkingTree !== true,
    },
  );
  success(report, ctx.json);
}

/**
 * Confirm draft cards from mine/auto → reviewed, then optional git push.
 */
export async function cmdExperienceConfirmDrafts(
  ctx: AppContext,
  options: { date?: string; push?: boolean; noPush?: boolean } = {},
): Promise<void> {
  const result = await confirmExperienceDrafts(ctx.vault, ctx.store, {
    date: options.date,
    push: options.noPush === true ? false : options.push,
  });
  success(result, ctx.json);
}
