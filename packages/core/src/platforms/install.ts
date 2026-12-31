import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  KMindError,
  type PlatformDescriptor,
  type PluginLedgerEntry,
} from '@kmind/shared';
import { assertPlatformDetected, detectPlatform } from './detect.js';
import { loadPluginLedger, upsertPluginLedgerEntry } from './ledger.js';
import {
  buildKmindMcpEntry,
  isKmindProjectLaunch,
} from './mcp-entry.js';
import {
  mergePlatformMcpConfig,
  mergeCordisPatchConfig,
  parseConfig,
  removeCordisPatchEntry,
  projectMcpTargetPath,
  removeMcpKeys,
  resolveInstallTargets,
  skipsProjectTarget,
  type CordisServerConfig,
  type MergeCordisResult,
  type MergeMcpResult,
} from './merge-config.js';
import { expandUserPath, type HomedirOptions } from './paths.js';
import { getPlatformDescriptor } from './registry.js';
import { installCursorVaultHook } from './cursor-hooks.js';
import {
  dshPatchPath,
  installDshVaultPlugin,
  installHermesVaultPlugin,
  installQoderVaultHook,
} from './session-vault.js';
import { copySkillsToDir } from './skills-copy.js';

export interface InstallPlatformOptions extends HomedirOptions {
  /** Absolute CLI entry for stdio MCP. Required unless dryRun+skip merge. */
  cliEntry: string;
  http?: boolean;
  httpHost?: string;
  httpPort?: number;
  skipSkills?: boolean;
  /** Root containing kmind-capture/SKILL.md. Required when skills are installed. */
  skillsPackRoot?: string;
  dryRun?: boolean;
  /** Skip detect (tests / explicit override). */
  force?: boolean;
  /**
   * Repo root for `install.projectMcpConfigPath` descriptors. Project-scope
   * targets write a portable `--vault .kmind-knowledge` pin, not an absolute
   * path; global-scope targets are never pinned, so one machine-wide config
   * can serve every workspace. Cursor, Qoder, Hermes, and DeepSeek Harness
   * also install a session locator that injects `vaultPath` for the open project.
   */
  repoRoot?: string;
}

export interface InstallPlatformResult {
  id: string;
  dryRun: boolean;
  /** First merge result (compat); see `mcpResults` for all targets. */
  mcp: MergeMcpResult | MergeCordisResult | null;
  /** All config-inject targets merged (global + project-level). */
  mcpResults: Array<MergeMcpResult | MergeCordisResult>;
  skillsDirs: string[];
  skillsCopied: string[];
  ledgerEntry: PluginLedgerEntry;
  skippedDuplicate: boolean;
  /** Project configs whose kmind-written entry was removed (`clientRoots`). */
  removedStale: string[];
}

/**
 * Install KMind into a platform: MCP merge + skills copy + ledger.
 * Idempotent; rolls back files written in this run on failure.
 */
export async function installPlatform(
  id: string,
  options: InstallPlatformOptions,
): Promise<InstallPlatformResult> {
  const descriptor = await getPlatformDescriptor(id, options);
  if (!options.force) {
    const detected = await detectPlatform(descriptor, options);
    assertPlatformDetected(detected);
  }

  const written: Array<{
    path: string;
    keysWritten: string[];
    format: PlatformDescriptor['install']['format'];
    kind: PlatformDescriptor['install']['kind'];
    entryId?: string;
  }> = [];
  const createdDirs: string[] = [];
  const removedStale: string[] = [];

  try {
    const mcpResults: Array<MergeMcpResult | MergeCordisResult> = [];
    if (
      descriptor.install.kind === 'config-inject' ||
      descriptor.install.kind === 'cordis-patch'
    ) {
      if (!options.cliEntry && !options.http) {
        throw new KMindError('cliEntry is required for stdio MCP install', {
          category: 'CONFIG_ERROR',
          severity: 'high',
          retryable: false,
          suggestion: 'Pass the absolute path to the kmind CLI entry',
        });
      }

      // Ledger tells us which keys kmind itself wrote → stale entries may be
      // rewritten (self-heal); foreign registrations stay untouched.
      const priorLedger = await loadPluginLedger(options);
      const managedPaths = new Set(
        (priorLedger.installed[id]?.files ?? []).map((f) =>
          path.resolve(f.path),
        ),
      );

      if (descriptor.install.kind === 'cordis-patch') {
        const patchPath = expandUserPath(
          descriptor.install.mcpConfigPath!,
          options,
        );
        mcpResults.push(
          await mergeCordisPatchConfig(descriptor, {
            homedir: options.homedir,
            profile: options.profile,
            entryId: descriptor.install.entryId ?? 'mcp-kmind',
            pluginName: descriptor.install.pluginName ?? '',
            serverConfig: buildCordisServerConfig(options),
            dryRun: options.dryRun,
            overwriteManaged: managedPaths.has(path.resolve(patchPath)),
          }),
        );
      } else {
        const targets = resolveInstallTargets(descriptor, {
          homedir: options.homedir,
          profile: options.profile,
          repoRoot: options.repoRoot,
        });
        if (targets.length === 0) {
          throw new KMindError(
            `No MCP config target for platform ${descriptor.id}`,
            {
              category: 'CONFIG_ERROR',
              severity: 'high',
              retryable: false,
              suggestion:
                'This descriptor is project-level only; run install from inside the repo or pass --project-path',
            },
          );
        }
        for (const target of targets) {
          const serverEntry =
            target.scope === 'project'
              ? buildKmindMcpEntry({
                  cliEntry: options.cliEntry || 'kmind',
                  http: options.http,
                  launch: 'portable',
                  vault: '.kmind-knowledge',
                })
              : buildKmindMcpEntry({
                  cliEntry: options.cliEntry || 'kmind',
                  http: options.http,
                });
          const overwriteManaged =
            managedPaths.has(path.resolve(target.path)) ||
            (target.scope === 'project' &&
              (await projectEntryIsKmindLaunch(
                target.path,
                descriptor.install.format,
                descriptor.install.mcpKeyPath,
              )));
          mcpResults.push(
            await mergePlatformMcpConfig(descriptor, {
              homedir: options.homedir,
              profile: options.profile,
              serverEntry,
              dryRun: options.dryRun,
              targetPath: target.path,
              overwriteManaged,
            }),
          );
        }

        const stalePath = projectMcpTargetPath(descriptor, options.repoRoot);
        const staleFile = stalePath
          ? priorLedger.installed[id]?.files.find(
              (f) => path.resolve(f.path) === path.resolve(stalePath),
            )
          : undefined;
        if (stalePath && staleFile && skipsProjectTarget(descriptor)) {
          if (!options.dryRun) {
            await removeMcpKeys(stalePath, descriptor.install.format, staleFile.keysWritten);
          }
          removedStale.push(stalePath);
        }
      }
      for (const mcp of mcpResults) {
        if (mcp.wrote) {
          written.push({
            path: mcp.targetPath,
            keysWritten: mcp.keysWritten,
            format: descriptor.install.format,
            kind: descriptor.install.kind,
            entryId: 'entryId' in mcp ? mcp.entryId : undefined,
          });
        }
      }
    }
    const mcp = mcpResults[0] ?? null;

    const skillsDirs: string[] = [];
    const skillsCopied: string[] = [];
    if (!options.skipSkills && descriptor.skills) {
      const skillsRoot = expandUserPath(descriptor.skills.dir, options);
      skillsDirs.push(skillsRoot);
      if (!options.dryRun) {
        if (!options.skillsPackRoot) {
          throw new KMindError('skillsPackRoot is required to install skills', {
            category: 'ADAPTER_ERROR',
            severity: 'medium',
            retryable: false,
            suggestion: 'Pass skills pack root or use --skip-skills',
          });
        }
        const before = await dirExists(skillsRoot);
        const copied = await copySkillsToDir(options.skillsPackRoot, skillsRoot);
        skillsCopied.push(...copied);
        if (!before) createdDirs.push(skillsRoot);
      }
    }

    if (id === 'cursor') {
      await installCursorVaultHook({
        homedir: options.homedir,
        profile: options.profile,
        dryRun: options.dryRun,
      });
    }
    if (id === 'qoder' || id === 'qoder-cn') {
      await installQoderVaultHook(id, {
        homedir: options.homedir,
        dryRun: options.dryRun,
      });
    }
    if (id === 'hermes') {
      await installHermesVaultPlugin({
        homedir: options.homedir,
        dryRun: options.dryRun,
      });
    }
    if (id === 'deepseek-harness') {
      await installDshVaultPlugin(dshPatchPath(options), {
        dryRun: options.dryRun,
      });
    }

    const ledgerEntry: PluginLedgerEntry = {
      id: descriptor.id,
      label: descriptor.label,
      kind: descriptor.install.kind,
      installedAt: new Date().toISOString(),
      files: mcpResults.map((r) => ({
        path: r.targetPath,
        keysWritten: r.keysWritten,
        bakPath: r.bakPath ?? undefined,
      })),
      skillsDirs,
      sessionSources: descriptor.sessions.map((s) => ({
        platform: descriptor.id,
        glob: s.glob,
        format: s.format,
      })),
    };

    if (!options.dryRun) {
      // Preserve prior bakPath if re-install skipped write
      if (mcp?.skippedDuplicate && !mcp.bakPath) {
        /* keep entry as-is */
      }
      await upsertPluginLedgerEntry(ledgerEntry, options);
    }

    return {
      id: descriptor.id,
      dryRun: Boolean(options.dryRun),
      mcp,
      mcpResults,
      skillsDirs,
      skillsCopied,
      ledgerEntry,
      skippedDuplicate:
        mcpResults.length > 0 && mcpResults.every((r) => r.skippedDuplicate),
      removedStale,
    };
  } catch (err) {
    if (!options.dryRun) {
      await rollbackWrites(written);
    }
    throw err;
  }
}

async function rollbackWrites(
  written: Array<{
    path: string;
    keysWritten: string[];
    format: PlatformDescriptor['install']['format'];
    kind: PlatformDescriptor['install']['kind'];
    entryId?: string;
  }>,
): Promise<void> {
  for (const w of [...written].reverse()) {
    try {
      if (w.kind === 'cordis-patch' && w.entryId) {
        await removeCordisPatchEntry(w.path, w.entryId);
      } else {
        await removeMcpKeys(w.path, w.format, w.keysWritten);
      }
    } catch {
      /* best-effort */
    }
  }
}

/**
 * Build the Cordis MCP-client `config` payload (stdio or Streamable HTTP).
 */
function buildCordisServerConfig(
  options: InstallPlatformOptions,
): CordisServerConfig {
  if (options.http) {
    const host = options.httpHost ?? '127.0.0.1';
    const port = options.httpPort ?? 7822;
    return {
      serverName: 'kmind',
      transport: 'streamable-http',
      url: `http://${host}:${port}/mcp`,
      failOnStartupError: true,
    };
  }
  // Global profile → never pin a vault. The DSH bridge injects the session
  // cwd as vaultPath; the stdio server itself does not treat host cwd as the project.
  const args = [options.cliEntry, 'mcp-serve'];
  return {
    serverName: 'kmind',
    transport: 'stdio',
    command: process.execPath,
    args,
    failOnStartupError: true,
  };
}

async function dirExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Project configs may still hold a machine-local kmind launch. Rewrite any
 * existing KMind stdio entry so committed project MCP stays portable.
 */
async function projectEntryIsKmindLaunch(
  targetPath: string,
  format: PlatformDescriptor['install']['format'],
  mcpKeyPath: string[] | undefined,
): Promise<boolean> {
  if (!mcpKeyPath) return false;
  try {
    const raw = await fs.readFile(targetPath, 'utf8');
    const parsed = parseConfig(raw, format);
    let current: unknown = parsed;
    for (const key of [...mcpKeyPath, 'kmind']) {
      if (!current || typeof current !== 'object' || Array.isArray(current)) {
        return false;
      }
      current = (current as Record<string, unknown>)[key];
    }
    return isKmindProjectLaunch(current);
  } catch {
    return false;
  }
}
