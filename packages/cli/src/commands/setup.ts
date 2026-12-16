import { KMindError } from '@kmind/shared';
import type { AppContext } from '../context.js';
import { success } from '../exit.js';
import { cmdAdaptersInstall } from './adapters.js';
import { findGitRoot } from './find-git-root.js';
import { cmdInit } from './init.js';
import { cmdStatus } from './status.js';

export interface SetupOptions {
  /** Force project vault (`.kmind-knowledge/`). */
  project?: boolean;
  /** Force personal vault (`~/.kmind`). */
  personal?: boolean;
  /** Adapters to install; default `['cursor']`. */
  adapters?: string[];
  cwd?: string;
  vault?: string;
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
 * One-shot idempotent setup: init vault + install MCP/skills adapters + status.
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
  const adapters =
    options.adapters && options.adapters.length > 0
      ? options.adapters
      : ['cursor'];

  for (const name of adapters) {
    if (!ctx.adapters.some((a) => a.name === name)) {
      throw new KMindError(`Unknown adapter: ${name}`, {
        category: 'ADAPTER_ERROR',
        severity: 'medium',
        retryable: false,
        suggestion: 'Run `kmind adapters list` to see available adapters',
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

  for (const name of adapters) {
    await cmdAdaptersInstall(ctx, name, { project, cwd });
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
      adapters,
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
