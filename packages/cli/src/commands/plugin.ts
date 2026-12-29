import os from 'node:os';
import {
  doctorPlatform,
  installPlatform,
  installScheduleEntry,
  listPlatforms,
  uninstallPlatform,
} from '@kmind/core';
import { selfCheck } from '@kmind/mcp-server';
import { KMindError } from '@kmind/shared';
import type { AppContext } from '../context.js';
import { fail, success } from '../exit.js';
import { resolveCliEntry } from './adapters.js';
import { findSkillsPackRoot } from './skills.js';

export interface PluginInstallCliOptions {
  dryRun?: boolean;
  http?: boolean;
  skipSkills?: boolean;
  /** Test hook: override home. */
  homedir?: string;
  force?: boolean;
  /** dsh profile (`~/.dsh/profiles/<profile>`); defaults to desktop. */
  profile?: string;
  /** Repo root for project-level MCP config (`.trae/mcp.json`, `.mcp.json`). */
  projectPath?: string;
}

/**
 * List known platforms with detect + install status.
 */
export async function cmdPluginList(
  ctx: AppContext,
  options: { homedir?: string } = {},
): Promise<void> {
  const rows = await listPlatforms({
    homedir: options.homedir ?? os.homedir(),
  });
  success(rows, ctx.json);
}

/**
 * Install KMind MCP (+ skills) into a platform via descriptor.
 */
export async function cmdPluginInstall(
  ctx: AppContext,
  id: string,
  options: PluginInstallCliOptions = {},
): Promise<void> {
  const homedir = options.homedir ?? os.homedir();
  let skillsPackRoot: string | undefined;
  if (!options.skipSkills) {
    try {
      skillsPackRoot = await findSkillsPackRoot();
    } catch (err) {
      fail(err, ctx.json);
      return;
    }
  }

  try {
    const result = await installPlatform(id, {
      homedir,
      profile: options.profile,
      cliEntry: resolveCliEntry(),
      http: options.http,
      skipSkills: options.skipSkills,
      skillsPackRoot,
      dryRun: options.dryRun,
      force: options.force,
      repoRoot: options.projectPath,
    });
    // Install → auto-organize: merge descriptor sessions into config.ingest.sources,
    // flip ingest.enabled, and register the ingest job with the daemon registry.
    // This is what makes capture run without further manual steps.
    let autoOrganize: AutoOrganizeResult | undefined;
    if (!options.dryRun && result.ledgerEntry.sessionSources.length > 0) {
      try {
        autoOrganize = await enableAutoOrganize(
          ctx,
          result.ledgerEntry.sessionSources,
          { homedir },
        );
      } catch (err) {
        // I1: config write failed after MCP/ledger wrote — roll the ledger back
        // so a retry starts clean, and surface a recovery hint.
        await rollbackLedgerFor(id, { homedir });
        throw new KMindError(
          `install wrote platform config but failed to save ingest sources: ${
            err instanceof Error ? err.message : String(err)
          }`,
          {
            category: 'CONFIG_ERROR',
            severity: 'high',
            retryable: true,
            suggestion:
              'MCP 配置已写入但自动采集未开启；已回滚安装台账。修复 config.yaml 后重跑 `kmind plugin install <id>`（MCP 会按台账刷新）。',
            cause: err,
          },
        );
      }
    }
    success(
      {
        installed: !result.dryRun,
        dryRun: result.dryRun,
        id: result.id,
        skippedDuplicate: result.skippedDuplicate,
        mcp: result.mcp
          ? {
              targetPath: result.mcp.targetPath,
              wrote: result.mcp.wrote,
              skippedDuplicate: result.mcp.skippedDuplicate,
              bakPath: result.mcp.bakPath,
            }
          : null,
        mcpTargets: result.mcpResults.map((r) => ({
          targetPath: r.targetPath,
          wrote: r.wrote,
          skippedDuplicate: r.skippedDuplicate,
        })),
        skillsDirs: result.skillsDirs,
        skillsCopied: result.skillsCopied,
        sessionSources: result.ledgerEntry.sessionSources,
        autoOrganize: autoOrganize ?? null,
        hint: result.dryRun
          ? 'Dry run only — no files written'
          : result.skippedDuplicate
            ? 'MCP kmind already present; ledger and ingest refreshed'
            : autoOrganize?.ingestEnabled
              ? 'Restart the platform agent so MCP/skills load; ingest runs automatically via daemon'
              : 'No session sources in descriptor — run `kmind ingest --sources` manually',
      },
      ctx.json,
    );
  } catch (err) {
    fail(err, ctx.json);
  }
}

/**
 * Remove a platform from the install ledger (rollback helper for I1).
 */
async function rollbackLedgerFor(
  id: string,
  options: { homedir?: string },
): Promise<void> {
  try {
    const { removePluginLedgerEntry } = await import('@kmind/core');
    await removePluginLedgerEntry(id, { homedir: options.homedir });
  } catch {
    /* best-effort */
  }
}

interface AutoOrganizeResult {
  ingestEnabled: boolean;
  sourcesAdded: number;
  scheduleJobs: string[];
  registryPath?: string;
}

/**
 * Wire a fresh install into the automatic ingest pipeline:
 * - append descriptor session sources to `config.ingest.sources` (idempotent)
 * - flip `config.ingest.enabled` when any source exists
 * - register the `ingest` job in the machine-local schedule registry
 */
async function enableAutoOrganize(
  ctx: AppContext,
  sessionSources: Array<{ platform: string; glob: string; format: string }>,
  options: { homedir?: string },
): Promise<AutoOrganizeResult> {
  const cfg = await ctx.vault.getConfig();
  const known = new Set(
    cfg.ingest.sources.map((s) => `${s.platform}::${s.glob}`),
  );
  let sourcesAdded = 0;
  for (const s of sessionSources) {
    const key = `${s.platform}::${s.glob}`;
    if (!known.has(key)) {
      cfg.ingest.sources.push({
        platform: s.platform,
        glob: s.glob,
        format: s.format,
      });
      known.add(key);
      sourcesAdded += 1;
    }
  }
  if (cfg.ingest.sources.length > 0) cfg.ingest.enabled = true;
  await ctx.vault.saveConfig(cfg);

  if (!cfg.ingest.enabled) {
    return { ingestEnabled: false, sourcesAdded, scheduleJobs: [] };
  }
  const registry = await installScheduleEntry(ctx.vault.root, ['ingest'], {
    homedir: options.homedir,
  });
  return {
    ingestEnabled: true,
    sourcesAdded,
    scheduleJobs: ['ingest'],
    registryPath: registry.path,
  };
}

/**
 * Doctor one platform.
 */
export async function cmdPluginDoctor(
  ctx: AppContext,
  id: string,
  options: {
    homedir?: string;
    probeHttp?: boolean;
    profile?: string;
    projectPath?: string;
    noRoundtrip?: boolean;
  } = {},
): Promise<void> {
  try {
    const report = await doctorPlatform(id, {
      homedir: options.homedir ?? os.homedir(),
      probeHttp: options.probeHttp,
      profile: options.profile,
      repoRoot: options.projectPath,
    });
    let roundtrip: { ok: boolean; tools: number; error?: string } | undefined;
    if (!options.noRoundtrip) {
      const check = await selfCheck({
        cliEntry: resolveCliEntry(),
        vault: ctx.vault.root,
      });
      roundtrip = {
        ok: check.ok,
        tools: check.tools.length,
        error: check.error,
      };
    }
    success({ ...report, roundtrip: roundtrip ?? null }, ctx.json);
  } catch (err) {
    fail(err, ctx.json);
  }
}

/**
 * Uninstall using ledger (precise key removal).
 */
export async function cmdPluginUninstall(
  ctx: AppContext,
  id: string,
  options: { homedir?: string; dryRun?: boolean; profile?: string } = {},
): Promise<void> {
  try {
    const result = await uninstallPlatform(id, {
      homedir: options.homedir ?? os.homedir(),
      dryRun: options.dryRun,
      profile: options.profile,
    });
    success(result, ctx.json);
  } catch (err) {
    if (err instanceof KMindError) {
      fail(err, ctx.json);
      return;
    }
    fail(err, ctx.json);
  }
}
