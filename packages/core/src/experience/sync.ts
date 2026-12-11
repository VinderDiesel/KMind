import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  KMindError,
  type SyncConflictPolicy,
} from '@kmind/shared';
import type { Vault } from '../storage/vault.js';
import { Importer } from '../migration/importer.js';
import { ensureTaxonomy } from './taxonomy.js';
import {
  enqueueSyncAction,
  loadPersonalSyncState,
  loadSyncQueue,
  savePersonalSyncState,
  saveSyncQueue,
} from './sync-state.js';

/** Paths allowed into the personal experience git remote. */
export const PERSONAL_GIT_ALLOWLIST = [
  'knowledge',
  'ontology',
  'asset-types',
  'taxonomy.yaml',
  'config.yaml',
  '.gitignore',
] as const;

const PERSONAL_GITIGNORE = [
  'raw/',
  'index.db',
  'index/',
  'audit/',
  'diagnostics/',
  '*.db',
  '.DS_Store',
  '',
].join('\n');

export interface SyncInitResult {
  remote: string;
  branch: string;
  initialized: boolean;
  message: string;
}

export interface SyncPushResult {
  ok: boolean;
  message: string;
  queued?: boolean;
}

export interface SyncPullResult {
  ok: boolean;
  message: string;
  imported?: number;
  queued?: boolean;
}

/**
 * Ensure .gitignore excludes raw/index/audit for personal vault git.
 */
export async function ensurePersonalGitIgnore(vault: Vault): Promise<void> {
  const file = path.join(vault.root, '.gitignore');
  try {
    await fs.access(file);
  } catch {
    await fs.writeFile(file, PERSONAL_GITIGNORE, 'utf8');
  }
}

/**
 * Initialize git remote as the slave backup for the personal vault.
 * Supports empty remote: local git init + first push.
 */
export async function initPersonalGitSync(
  vault: Vault,
  options: { remote: string; branch?: string },
): Promise<SyncInitResult> {
  const remote = options.remote.trim();
  if (!remote) {
    throw new KMindError('remote URL required', {
      category: 'CONFIG_ERROR',
      severity: 'high',
      retryable: true,
      suggestion: 'Pass --remote git@… or https://…',
    });
  }
  const branch = options.branch?.trim() || 'main';
  assertGitAvailable();
  await ensureTaxonomy(vault);
  await ensurePersonalGitIgnore(vault);

  const gitDir = path.join(vault.root, '.git');
  let initialized = false;
  try {
    await fs.access(gitDir);
  } catch {
    runGit(vault.root, ['-c', 'init.templateDir=', 'init', '-b', branch]);
    initialized = true;
  }

  // Set or update remote origin
  const remotes = runGit(vault.root, ['remote'], { allowFail: true });
  if (!remotes.stdout.split('\n').map((s) => s.trim()).includes('origin')) {
    runGit(vault.root, ['remote', 'add', 'origin', remote]);
  } else {
    runGit(vault.root, ['remote', 'set-url', 'origin', remote]);
  }

  await commitAllowlistIfDirty(vault, 'kmind experience: initial sync');

  const push = runGit(
    vault.root,
    ['push', '-u', 'origin', branch],
    { allowFail: true },
  );

  const config = await vault.getConfig();
  config.experience = {
    ...config.experience,
    enabled: true,
    sync: {
      ...config.experience.sync,
      enabled: true,
      remote,
      branch,
    },
  };
  await vault.saveConfig(config);

  const state = await loadPersonalSyncState(vault);
  await savePersonalSyncState(vault, {
    ...state,
    remote,
    branch,
    lastPushAt: new Date().toISOString(),
    lastOk: push.status === 0,
    lastError: push.status === 0 ? undefined : push.stderr || push.stdout,
  });

  return {
    remote,
    branch,
    initialized,
    message:
      push.status === 0
        ? 'Git sync initialized and pushed'
        : `Git initialized; push deferred: ${push.stderr || push.stdout}`,
  };
}

/**
 * Push allowlisted personal vault paths to the configured remote.
 */
export async function pushPersonalGitSync(
  vault: Vault,
): Promise<SyncPushResult> {
  const config = await vault.getConfig();
  const remote = config.experience.sync.remote;
  const branch = config.experience.sync.branch || 'main';
  if (!config.experience.sync.enabled || !remote) {
    throw new KMindError('Personal git sync not configured', {
      category: 'CONFIG_ERROR',
      severity: 'medium',
      retryable: true,
      suggestion: 'kmind experience sync init --remote <url>',
    });
  }

  assertGitAvailable();
  await ensureTaxonomy(vault);
  await ensurePersonalGitIgnore(vault);
  await commitAllowlistIfDirty(
    vault,
    `kmind experience sync ${new Date().toISOString()}`,
  );

  const push = runGit(vault.root, ['push', 'origin', branch], {
    allowFail: true,
  });
  const state = await loadPersonalSyncState(vault);

  if (push.status !== 0) {
    await enqueueSyncAction(vault, {
      action: 'push',
      lastError: push.stderr || push.stdout,
      nextAttemptAt: new Date(
        Date.now() + (config.experience.sync.retry.backoffMs[0] ?? 5000),
      ).toISOString(),
    });
    await savePersonalSyncState(vault, {
      ...state,
      remote,
      branch,
      lastOk: false,
      lastError: push.stderr || push.stdout,
      pendingRetries: (state.pendingRetries ?? 0) + 1,
    });
    return {
      ok: false,
      queued: true,
      message: push.stderr || push.stdout || 'push failed; queued for retry',
    };
  }

  await savePersonalSyncState(vault, {
    ...state,
    remote,
    branch,
    lastPushAt: new Date().toISOString(),
    lastOk: true,
    lastError: undefined,
    pendingRetries: 0,
  });
  return { ok: true, message: 'pushed' };
}

/**
 * Pull from remote and merge into local personal vault (local is source of truth on conflict).
 */
export async function pullPersonalGitSync(
  vault: Vault,
  options: { conflictPolicy?: SyncConflictPolicy } = {},
): Promise<SyncPullResult> {
  const config = await vault.getConfig();
  const remote = config.experience.sync.remote;
  const branch = config.experience.sync.branch || 'main';
  const conflict =
    options.conflictPolicy ?? config.experience.sync.conflictPolicy ?? 'skip';

  if (!config.experience.sync.enabled || !remote) {
    throw new KMindError('Personal git sync not configured', {
      category: 'CONFIG_ERROR',
      severity: 'medium',
      retryable: true,
      suggestion: 'kmind experience sync init --remote <url>',
    });
  }

  assertGitAvailable();
  const fetch = runGit(vault.root, ['fetch', 'origin', branch], {
    allowFail: true,
  });
  if (fetch.status !== 0) {
    await enqueueSyncAction(vault, {
      action: 'pull',
      lastError: fetch.stderr || fetch.stdout,
    });
    return {
      ok: false,
      queued: true,
      message: fetch.stderr || fetch.stdout || 'fetch failed; queued',
    };
  }

  const merge = runGit(
    vault.root,
    ['merge', '--no-edit', `origin/${branch}`],
    { allowFail: true },
  );

  // If merge left conflicts, resolve knowledge via Importer policy into a staging copy.
  if (merge.status !== 0 && /CONFLICT/i.test(merge.stdout + merge.stderr)) {
    const staging = await fs.mkdtemp(
      path.join(vault.root, '.kmind-sync-pull-'),
    );
    try {
      // Working tree already has conflicted files; importer merge from vault root knowledge
      const importer = new Importer(vault);
      const result = await importer.importFromDirectory(vault.root, {
        merge: true,
        conflict,
      });
      runGit(vault.root, ['add', '-A', '--', 'knowledge'], { allowFail: true });
      runGit(
        vault.root,
        [
          '-c',
          'user.email=kmind@local',
          '-c',
          'user.name=kmind',
          'commit',
          '-m',
          'kmind experience: resolve sync conflicts',
        ],
        { allowFail: true },
      );
      const state = await loadPersonalSyncState(vault);
      await savePersonalSyncState(vault, {
        ...state,
        lastPullAt: new Date().toISOString(),
        lastOk: true,
        lastError: undefined,
      });
      return {
        ok: true,
        message: `merged with conflicts resolved (${conflict})`,
        imported: result.imported,
      };
    } finally {
      await fs.rm(staging, { recursive: true, force: true });
    }
  }

  if (merge.status !== 0) {
    await enqueueSyncAction(vault, {
      action: 'pull',
      lastError: merge.stderr || merge.stdout,
    });
    return {
      ok: false,
      queued: true,
      message: merge.stderr || merge.stdout || 'merge failed; queued',
    };
  }

  const state = await loadPersonalSyncState(vault);
  await savePersonalSyncState(vault, {
    ...state,
    remote,
    branch,
    lastPullAt: new Date().toISOString(),
    lastOk: true,
    lastError: undefined,
  });
  return { ok: true, message: 'pulled' };
}

/**
 * Retry queued push/pull actions with backoff.
 */
export async function retryPersonalGitSync(
  vault: Vault,
): Promise<{ processed: number; results: Array<SyncPushResult | SyncPullResult> }> {
  const config = await vault.getConfig();
  const queue = await loadSyncQueue(vault);
  const maxAttempts = config.experience.sync.retry.maxAttempts;
  const backoff = config.experience.sync.retry.backoffMs;
  const now = Date.now();
  const remaining = [];
  const results: Array<SyncPushResult | SyncPullResult> = [];
  let processed = 0;

  for (const item of queue) {
    if (item.nextAttemptAt && Date.parse(item.nextAttemptAt) > now) {
      remaining.push(item);
      continue;
    }
    if (item.attempts >= maxAttempts) {
      remaining.push(item);
      continue;
    }
    processed += 1;
    const result =
      item.action === 'push'
        ? await pushPersonalGitSync(vault)
        : await pullPersonalGitSync(vault);
    results.push(result);
    if (!result.ok) {
      const attempts = item.attempts + 1;
      const delay = backoff[Math.min(attempts - 1, backoff.length - 1)] ?? 60_000;
      remaining.push({
        ...item,
        attempts,
        lastError: result.message,
        nextAttemptAt: new Date(Date.now() + delay).toISOString(),
      });
    }
  }

  await saveSyncQueue(vault, remaining);
  const state = await loadPersonalSyncState(vault);
  await savePersonalSyncState(vault, {
    ...state,
    pendingRetries: remaining.length,
  });
  return { processed, results };
}

/**
 * Sync status snapshot for digest / CLI.
 */
export async function personalGitSyncStatus(vault: Vault): Promise<{
  state: Awaited<ReturnType<typeof loadPersonalSyncState>>;
  queueLength: number;
  config: { enabled: boolean; remote?: string; branch: string };
}> {
  const config = await vault.getConfig();
  const state = await loadPersonalSyncState(vault);
  const queue = await loadSyncQueue(vault);

  if (await gitDirExists(vault)) {
    const aheadBehind = runGit(
      vault.root,
      [
        'rev-list',
        '--left-right',
        '--count',
        `HEAD...origin/${config.experience.sync.branch || 'main'}`,
      ],
      { allowFail: true },
    );
    if (aheadBehind.status === 0) {
      const [ahead, behind] = aheadBehind.stdout
        .trim()
        .split(/\s+/)
        .map((n) => Number(n));
      state.ahead = Number.isFinite(ahead) ? ahead : undefined;
      state.behind = Number.isFinite(behind) ? behind : undefined;
    }
  }

  return {
    state,
    queueLength: queue.length,
    config: {
      enabled: config.experience.sync.enabled,
      remote: config.experience.sync.remote,
      branch: config.experience.sync.branch || 'main',
    },
  };
}

/**
 * Optional auto-push after review when configured.
 */
export async function maybeAutoPushAfterReview(
  vault: Vault,
): Promise<{ pushed: boolean; message: string }> {
  const config = await vault.getConfig();
  if (!config.experience.sync.autoPushOnReview) {
    return { pushed: false, message: 'autoPushOnReview=false' };
  }
  if (!config.experience.sync.enabled || !config.experience.sync.remote) {
    return { pushed: false, message: 'sync not configured' };
  }
  const result = await pushPersonalGitSync(vault);
  return { pushed: result.ok, message: result.message };
}

/**
 * Recent git log for version history.
 */
export function personalGitHistory(
  vault: Vault,
  limit = 20,
): { ok: boolean; log: string } {
  try {
    assertGitAvailable();
  } catch (err) {
    return { ok: false, log: String(err) };
  }
  const result = runGit(
    vault.root,
    ['log', `-${Math.min(Math.max(limit, 1), 100)}`, '--oneline', '--', ...PERSONAL_GIT_ALLOWLIST],
    { allowFail: true },
  );
  return {
    ok: result.status === 0,
    log: result.stdout || result.stderr,
  };
}

/**
 * Return allowlist entries that currently exist under the vault root.
 * Never pass missing pathspecs to `git add` (fatal: pathspec did not match).
 */
export async function existingAllowlistPaths(
  vault: Vault,
): Promise<string[]> {
  const existing: string[] = [];
  for (const name of PERSONAL_GIT_ALLOWLIST) {
    try {
      await fs.access(path.join(vault.root, name));
      existing.push(name);
    } catch {
      /* skip missing */
    }
  }
  return existing;
}

async function stageAllowlist(vault: Vault): Promise<string[]> {
  const existing = await existingAllowlistPaths(vault);
  if (existing.length === 0) return [];
  // Stage only paths that exist — never expand the full allowlist blindly.
  runGit(vault.root, ['add', '-A', '--', ...existing], { allowFail: true });
  return existing;
}

/**
 * Stage existing allowlist paths and create a commit when the index is dirty.
 */
async function commitAllowlistIfDirty(
  vault: Vault,
  message: string,
): Promise<boolean> {
  const staged = await stageAllowlist(vault);
  if (staged.length === 0) return false;

  const porcelain = runGit(vault.root, ['status', '--porcelain'], {
    allowFail: true,
  });
  if (!porcelain.stdout.trim()) return false;

  // Re-stage in case status shows untracked under allowlist dirs.
  await stageAllowlist(vault);
  const commit = runGit(
    vault.root,
    [
      '-c',
      'user.email=kmind@local',
      '-c',
      'user.name=kmind',
      'commit',
      '-m',
      message,
    ],
    { allowFail: true },
  );
  return commit.status === 0;
}

async function gitDirExists(vault: Vault): Promise<boolean> {
  try {
    await fs.access(path.join(vault.root, '.git'));
    return true;
  } catch {
    return false;
  }
}

function assertGitAvailable(): void {
  const gitCheck = spawnSync('git', ['--version'], { encoding: 'utf8' });
  if (gitCheck.status !== 0) {
    throw new KMindError('git not found on PATH', {
      category: 'CONFIG_ERROR',
      severity: 'high',
      retryable: false,
      suggestion: 'Install git',
    });
  }
}

function runGit(
  cwd: string,
  args: string[],
  options: { allowFail?: boolean } = {},
): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
  });
  if (!options.allowFail && r.status !== 0) {
    throw new KMindError(
      `git ${args.join(' ')} failed: ${r.stderr || r.stdout}`,
      {
        category: 'CONFIG_ERROR',
        severity: 'high',
        retryable: true,
        suggestion: 'Check git remote and credentials',
      },
    );
  }
  return {
    status: r.status,
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
  };
}
