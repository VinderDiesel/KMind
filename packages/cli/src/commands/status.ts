import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  createVault,
  isKmindProjectLaunch,
  isMachineLocalKmindEntry,
  PROJECT_VAULT_DIRNAME,
  projectVaultPath,
  resolveVaultRoot,
  schedulePidPath,
  SqliteStore,
} from '@kmind/core';
import { ExitCode } from '@kmind/shared';
import { success } from '../exit.js';
import { findGitRoot } from './find-git-root.js';
import {
  DEFAULT_HTTP_PORT,
  getMcpDaemonStatus,
  type McpDaemonStatus,
} from './mcp-serve.js';

export interface StatusOptions {
  vault?: string;
  cwd?: string;
  json?: boolean;
  host?: string;
  port?: number;
  /** When false, do not process.exit on not ready (default true for CLI). */
  exitOnNotReady?: boolean;
}

export interface McpPinStatus {
  checked: boolean;
  pinned: boolean;
  /** True when the project MCP entry is the portable `kmind --vault .kmind-knowledge` launch. */
  portable: boolean;
  configPath: string | null;
  vaultInArgs: string | null;
  expectedVault: string | null;
}

export interface ReadyStatus {
  ready: boolean;
  mode: 'project' | 'personal';
  vault: {
    path: string;
    exists: boolean;
    project: boolean;
  };
  mcpPin: McpPinStatus;
  mcpDaemon: Pick<
    McpDaemonStatus,
    'running' | 'pid' | 'healthOk' | 'url' | 'healthUrl'
  >;
  scheduleDaemon: {
    alive: boolean;
    pid: number | null;
  };
  knowledge: {
    assetCount: number | null;
    lastCompileAt: string | null;
  };
  next: string;
}

/**
 * Aggregate one-glance readiness without mutating vault or configs.
 */
export async function collectReadyStatus(
  options: StatusOptions = {},
): Promise<ReadyStatus> {
  const cwd = options.cwd ?? process.cwd();
  const gitRoot = await findGitRoot(cwd);
  const explicit = options.vault;

  let vaultPath: string;
  if (explicit) {
    vaultPath = path.resolve(explicit);
  } else if (gitRoot) {
    // Inside a git repo, status targets the project vault slot even if missing,
    // so next-step hints point at `kmind setup` instead of ~/.kmind.
    vaultPath = projectVaultPath(gitRoot);
  } else {
    vaultPath = await resolveVaultRoot({ cwd });
  }

  const project =
    path.basename(vaultPath) === PROJECT_VAULT_DIRNAME ||
    Boolean(gitRoot && vaultPath === projectVaultPath(gitRoot));
  const mode: ReadyStatus['mode'] = project ? 'project' : 'personal';

  const vault = createVault(vaultPath);
  const exists = await vault.exists();

  const mcpPin = project
    ? await inspectProjectMcpPin(gitRoot, vaultPath)
    : {
        checked: false,
        pinned: true,
        portable: false,
        configPath: null,
        vaultInArgs: null,
        expectedVault: null,
      };

  const mcpDaemonFull = await getMcpDaemonStatus({
    vault: exists ? vaultPath : explicit,
    host: options.host ?? '127.0.0.1',
    port: options.port ?? DEFAULT_HTTP_PORT,
  });

  let scheduleDaemon: ReadyStatus['scheduleDaemon'] = {
    alive: false,
    pid: null,
  };
  let knowledge: ReadyStatus['knowledge'] = {
    assetCount: null,
    lastCompileAt: null,
  };

  if (exists) {
    scheduleDaemon = await readScheduleDaemon(vault);
    const store = new SqliteStore(vault.indexPath);
    try {
      await store.migrate();
      knowledge = {
        assetCount: await store.countAssets(),
        lastCompileAt: await store.getLastCompileTime(),
      };
    } catch {
      knowledge = { assetCount: null, lastCompileAt: null };
    } finally {
      store.close();
    }
  }

  // Missing pin does not fail readiness: Cursor IDE can still follow roots.
  // Agent Host cannot, so the hint asks for a project-level pin.
  const ready = exists;
  const next = buildNextHint({
    ready,
    exists,
    project,
    mcpPin,
    mcpDaemon: mcpDaemonFull,
  });

  return {
    ready,
    mode,
    vault: { path: vaultPath, exists, project },
    mcpPin,
    mcpDaemon: {
      running: mcpDaemonFull.running,
      pid: mcpDaemonFull.pid,
      healthOk: mcpDaemonFull.healthOk,
      url: mcpDaemonFull.url,
      healthUrl: mcpDaemonFull.healthUrl,
    },
    scheduleDaemon,
    knowledge,
    next,
  };
}

/**
 * Print readiness snapshot; exit non-zero when core setup is incomplete.
 */
export async function cmdStatus(options: StatusOptions = {}): Promise<ReadyStatus> {
  const snapshot = await collectReadyStatus(options);
  success(snapshot, options.json ?? false);
  if (!snapshot.ready && options.exitOnNotReady !== false) {
    process.exit(ExitCode.CONFIG);
  }
  return snapshot;
}

async function inspectProjectMcpPin(
  gitRoot: string | null,
  expectedVault: string,
): Promise<McpPinStatus> {
  if (!gitRoot) {
    return {
      checked: true,
      pinned: false,
      portable: false,
      configPath: null,
      vaultInArgs: null,
      expectedVault,
    };
  }
  const configPath = path.join(gitRoot, '.cursor', 'mcp.json');
  try {
    const raw = await fs.readFile(configPath, 'utf8');
    const parsed = JSON.parse(raw) as {
      mcpServers?: Record<string, unknown>;
    };
    const entry = parsed.mcpServers?.kmind;
    const portable =
      isKmindProjectLaunch(entry) && !isMachineLocalKmindEntry(entry);
    const args =
      entry && typeof entry === 'object' && !Array.isArray(entry)
        ? (entry as { args?: unknown }).args
        : undefined;
    if (!Array.isArray(args)) {
      return {
        checked: true,
        pinned: portable,
        portable,
        configPath,
        vaultInArgs: null,
        expectedVault,
      };
    }
    const strArgs = args.map(String);
    const vaultFlag = strArgs.indexOf('--vault');
    const vaultArg =
      vaultFlag >= 0 && vaultFlag + 1 < strArgs.length
        ? strArgs[vaultFlag + 1]!
        : null;
    const vaultInArgs =
      vaultArg === null
        ? null
        : path.isAbsolute(vaultArg)
          ? path.resolve(vaultArg)
          : path.resolve(gitRoot, vaultArg);
    const pinned =
      portable ||
      (vaultInArgs !== null &&
        path.resolve(vaultInArgs) === path.resolve(expectedVault));
    return {
      checked: true,
      pinned,
      portable,
      configPath,
      vaultInArgs,
      expectedVault,
    };
  } catch {
    return {
      checked: true,
      pinned: false,
      portable: false,
      configPath,
      vaultInArgs: null,
      expectedVault,
    };
  }
}

async function readScheduleDaemon(
  vault: ReturnType<typeof createVault>,
): Promise<ReadyStatus['scheduleDaemon']> {
  const pidFile = schedulePidPath(vault);
  try {
    const raw = (await fs.readFile(pidFile, 'utf8')).trim();
    const pid = Number.parseInt(raw, 10);
    if (!Number.isFinite(pid)) {
      return { alive: false, pid: null };
    }
    try {
      process.kill(pid, 0);
      return { alive: true, pid };
    } catch {
      return { alive: false, pid };
    }
  } catch {
    return { alive: false, pid: null };
  }
}

function buildNextHint(input: {
  ready: boolean;
  exists: boolean;
  project: boolean;
  mcpPin: McpPinStatus;
  mcpDaemon: McpDaemonStatus;
}): string {
  if (!input.exists) {
    return 'Run `kmind setup` (git repo → project vault) or `kmind setup --personal`';
  }
  if (input.project && !input.mcpPin.pinned && !input.mcpPin.portable) {
    return 'Global MCP needs the platform session locator — run `kmind setup agent <platform> --project-path .` or `kmind doctor --agent`';
  }
  if (input.mcpDaemon.running && input.mcpDaemon.healthOk === false) {
    return 'MCP HTTP daemon is up but /health failed — check `kmind mcp-serve --status` / logs, or `kmind mcp-serve --stop` then restart';
  }
  if (input.ready) {
    return 'Reload IDE / Agent window, then confirm MCP kmind_status vaultPath matches the path above';
  }
  return 'Run `kmind setup`';
}
