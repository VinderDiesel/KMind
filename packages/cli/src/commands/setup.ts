import path from 'node:path';
import {
  getPlatformDescriptor,
  installPlatform,
  loadPlatformRegistry,
  projectVaultPath,
} from '@kmind/core';
import { KMindError } from '@kmind/shared';
import type { AppContext } from '../context.js';
import { success } from '../exit.js';
import { resolveCliEntry } from './adapters.js';
import { findGitRoot } from './find-git-root.js';
import { cmdInit } from './init.js';
import { findSkillsPackRoot } from './skills.js';
import { cmdStatus } from './status.js';

export interface SetupOptions {
  /** Force project vault (`.kmind-knowledge/`). */
  project?: boolean;
  /** Force personal vault (`~/.kmind`). */
  personal?: boolean;
  /** Platform descriptor ids to install; default `['cursor']`. */
  adapters?: string[];
  cwd?: string;
  vault?: string;
  /** Test hook: expand descriptor paths against this home. */
  homedir?: string;
  /** Persist ingest block (project mode). */
  ingestPolicy?: 'off' | 'draft' | 'auto';
  ingestSources?: Array<{ platform: string; glob: string; format: string }>;
}

/**
 * Resolve whether setup should use project vault mode.
 * Default: project when cwd is inside a git repo; otherwise personal.
 */
export async function resolveSetupProjectMode(
  options: Pick<SetupOptions, 'project' | 'personal' | 'cwd'>,
): Promise<boolean> {
  if (options.personal && options.project) {
    throw new KMindError('Use only one of --project or --personal', {
      category: 'CONFIG_ERROR',
      severity: 'medium',
      retryable: false,
      suggestion: 'Omit both to auto-detect from git, or pass a single flag',
    });
  }
  if (options.personal) return false;
  if (options.project) return true;
  const root = await findGitRoot(options.cwd ?? process.cwd());
  return root !== null;
}

/**
 * One-shot idempotent setup: init vault + descriptor-driven MCP/skills
 * install per platform + status. Platform names are validated against the
 * platform registry (adapters merged into descriptors).
 */
export async function cmdSetup(
  ctx: AppContext,
  options: SetupOptions = {},
): Promise<void> {
  const cwd = options.cwd ?? process.cwd();
  const project = await resolveSetupProjectMode({
    project: options.project,
    personal: options.personal,
    cwd,
  });
  const platforms =
    options.adapters && options.adapters.length > 0
      ? options.adapters
      : ['cursor'];

  const descriptors = await loadPlatformRegistry({ homedir: options.homedir });
  const known = new Set(descriptors.map((d) => d.id));
  for (const id of platforms) {
    if (!known.has(id)) {
      throw new KMindError(`Unknown platform: ${id}`, {
        category: 'ADAPTER_ERROR',
        severity: 'medium',
        retryable: false,
        suggestion: 'Run `kmind plugin list` to see available platforms',
      });
    }
  }

  await cmdInit(ctx, {
    project,
    cwd,
    linkExperience: false,
    ingestPolicy: options.ingestPolicy,
    ingestSources: options.ingestSources,
  });

  const repoRoot = project ? (await findGitRoot(cwd)) ?? path.resolve(cwd) : undefined;
  let skillsPackRoot: string | undefined;
  try {
    skillsPackRoot = await findSkillsPackRoot();
  } catch {
    skillsPackRoot = undefined;
  }
  for (const id of platforms) {
    const descriptor = await getPlatformDescriptor(id, {
      homedir: options.homedir,
    });
    await installPlatform(id, {
      homedir: options.homedir,
      cliEntry: resolveCliEntry(),
      vault: repoRoot ? projectVaultPath(repoRoot) : ctx.vault.root,
      skillsPackRoot,
      skipSkills: skillsPackRoot === undefined,
      // Setup installs by intent, not by detect — same as the old adapters path.
      force: true,
      repoRoot: descriptor.install.projectMcpConfigPath ? repoRoot : undefined,
    });
  }

  const snapshot = await cmdStatus({
    cwd,
    vault: options.vault,
    json: ctx.json,
    exitOnNotReady: false,
  });

  success(
    {
      ok: snapshot.ready,
      mode: project ? 'project' : 'personal',
      platforms,
      vaultPath: snapshot.vault.path,
      ready: snapshot.ready,
      next: snapshot.next,
      hint: 'Reload IDE / Agent window after setup. Daily use does not need mcp-serve --daemon.',
    },
    ctx.json,
  );

  if (!snapshot.ready) {
    throw new KMindError('Setup finished but readiness check failed', {
      category: 'CONFIG_ERROR',
      severity: 'high',
      retryable: true,
      suggestion: snapshot.next,
    });
  }
}
