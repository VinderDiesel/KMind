import { promises as fs } from 'node:fs';
import {
  KMindError,
  type PlatformDescriptor,
  type PluginLedgerEntry,
} from '@kmind/shared';
import { assertPlatformDetected, detectPlatform } from './detect.js';
import { upsertPluginLedgerEntry } from './ledger.js';
import { buildKmindMcpEntry } from './mcp-entry.js';
import {
  mergePlatformMcpConfig,
  mergeCordisPatchConfig,
  removeCordisPatchEntry,
  removeMcpKeys,
  resolveInstallTargets,
  type CordisServerConfig,
  type MergeCordisResult,
  type MergeMcpResult,
} from './merge-config.js';
import { expandUserPath, type HomedirOptions } from './paths.js';
import { getPlatformDescriptor } from './registry.js';
import { copySkillsToDir } from './skills-copy.js';

export interface InstallPlatformOptions extends HomedirOptions {
  /** Absolute CLI entry for stdio MCP. Required unless dryRun+skip merge. */
  cliEntry: string;
  http?: boolean;
  httpHost?: string;
  httpPort?: number;
  vault?: string;
  skipSkills?: boolean;
  /** Root containing kmind-capture/SKILL.md. Required when skills are installed. */
  skillsPackRoot?: string;
  dryRun?: boolean;
  /** Skip detect (tests / explicit override). */
  force?: boolean;
  /** Repo root for `install.projectMcpConfigPath` descriptors. */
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

      if (descriptor.install.kind === 'cordis-patch') {
        mcpResults.push(
          await mergeCordisPatchConfig(descriptor, {
            homedir: options.homedir,
            profile: options.profile,
            entryId: descriptor.install.entryId ?? 'mcp-kmind',
            pluginName: descriptor.install.pluginName ?? '',
            serverConfig: buildCordisServerConfig(options),
            dryRun: options.dryRun,
          }),
        );
      } else {
        const serverEntry = buildKmindMcpEntry({
          cliEntry: options.cliEntry || 'kmind',
          http: options.http,
          vault: options.vault,
        });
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
        for (const targetPath of targets) {
          mcpResults.push(
            await mergePlatformMcpConfig(descriptor, {
              homedir: options.homedir,
              profile: options.profile,
              serverEntry,
              dryRun: options.dryRun,
              targetPath,
            }),
          );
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
  const args =
    options.vault && options.vault.length > 0
      ? [options.cliEntry, '--vault', options.vault, 'mcp-serve']
      : [options.cliEntry, 'mcp-serve'];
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
