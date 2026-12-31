import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  RULES_SECTION_LEDGER_KEY,
  clearAgentHealthFile,
  collectAgentHealth,
  doctorPlatform,
  findProjectVault,
  getPlatformDescriptor,
  installPlatform,
  listPlatforms,
  loadPluginLedger,
  upsertKmindSection,
  upsertPluginLedgerEntry,
} from '@kmind/core';
import { KMindError } from '@kmind/shared';
import { selfCheck } from '@kmind/mcp-server';
import type { AppContext } from '../context.js';
import { fail, success } from '../exit.js';
import { resolveCliEntry } from './adapters.js';
import { findProjectContextTemplateRoot } from './project-context.js';
import { findSkillsPackRoot } from './skills.js';

export interface SetupAgentOptions {
  /** Platform ids to set up; ignored when `all` is true. */
  ids: string[];
  /** Set up every detected platform. */
  all?: boolean;
  dryRun?: boolean;
  /** Repo root for project-level MCP config + rule sections (default: cwd). */
  projectPath?: string;
  /** Skip the MCP stdio round-trip self check (CI / no-subprocess envs). */
  noRoundtrip?: boolean;
  /** Test hook: override home. */
  homedir?: string;
  /** Skip detect (explicit override). */
  force?: boolean;
}

interface PlatformSetupResult {
  id: string;
  installed: boolean;
  mcpTargets: Array<{ targetPath: string; wrote: boolean }>;
  rules: Array<{ path: string; action: string }>;
  doctorOk: boolean;
  roundtrip?: { ok: boolean; tools: number; error?: string };
}

/**
 * `kmind setup agent` — one-shot onboarding for a coding agent:
 * MCP config (global and/or project) + kmind skills + AGENTS/CLAUDE protocol
 * section + doctor (+ optional stdio round-trip proof).
 */
export async function cmdSetupAgent(
  ctx: AppContext,
  options: SetupAgentOptions,
): Promise<void> {
  try {
    const homedir = options.homedir ?? os.homedir();
    const repoRoot = path.resolve(options.projectPath ?? process.cwd());

    if (!options.all && options.ids.length === 0) {
      throw new KMindError('Specify platform ids or --all', {
        category: 'CONFIG_ERROR',
        severity: 'medium',
        retryable: false,
        suggestion: 'Example: kmind setup agent trae --all',
      });
    }

    let ids = options.ids;
    let skipped: string[] = [];
    if (options.all) {
      const rows = await listPlatforms({ homedir });
      ids = rows.filter((r) => r.detected).map((r) => r.id);
      skipped = rows.filter((r) => !r.detected).map((r) => r.id);
    }

    let skillsPackRoot: string | undefined;
    try {
      skillsPackRoot = await findSkillsPackRoot();
    } catch {
      /* skills optional — only needed when a descriptor declares them */
    }

    const results: PlatformSetupResult[] = [];
    for (const id of ids) {
      results.push(
        await setupOnePlatform(ctx, id, {
          homedir,
          repoRoot,
          cliEntry: resolveCliEntry(),
          skillsPackRoot,
          dryRun: options.dryRun,
          noRoundtrip: options.noRoundtrip,
          force: options.force,
        }),
      );
    }

    if (!options.dryRun && results.length > 0) {
      const vaultRoot = await findProjectVault(repoRoot);
      if (vaultRoot) {
        const platforms = ids.length > 0 ? ids : ['cursor'];
        let allOk = true;
        for (const platform of platforms) {
          const health = await collectAgentHealth({
            cwd: repoRoot,
            homedir,
            platform,
          });
          if (!health.ok) allOk = false;
        }
        if (allOk) {
          await clearAgentHealthFile(vaultRoot);
        }
      }
    }

    success(
      {
        dryRun: Boolean(options.dryRun),
        repoRoot,
        platforms: results,
        skippedNotDetected: skipped,
        hint: options.dryRun
          ? 'Dry run only — rerun without --dry-run to write'
          : 'Restart each agent so MCP config and skills load',
      },
      ctx.json,
    );
  } catch (err) {
    fail(err, ctx.json);
  }
}

async function setupOnePlatform(
  ctx: AppContext,
  id: string,
  options: {
    homedir: string;
    repoRoot: string;
    cliEntry: string;
    skillsPackRoot?: string;
    dryRun?: boolean;
    noRoundtrip?: boolean;
    force?: boolean;
  },
): Promise<PlatformSetupResult> {
  const descriptor = await getPlatformDescriptor(id, {
    homedir: options.homedir,
  });
  const isProjectLevel = Boolean(descriptor.install.projectMcpConfigPath);

  const install = await installPlatform(id, {
    homedir: options.homedir,
    cliEntry: options.cliEntry,
    skillsPackRoot: options.skillsPackRoot,
    dryRun: options.dryRun,
    force: options.force,
    repoRoot: isProjectLevel ? options.repoRoot : undefined,
  });

  const rules: PlatformSetupResult['rules'] = [];
  if (isProjectLevel && !options.dryRun) {
    rules.push(...(await injectRuleSections(options.repoRoot)));
    if (rules.some((r) => r.action !== 'section_unchanged')) {
      const ledger = await loadPluginLedger({ homedir: options.homedir });
      const entry = ledger.installed[id];
      if (entry) {
        for (const r of rules) {
          if (r.action === 'section_unchanged') continue;
          if (
            !entry.files.some(
              (f) =>
                f.path === r.path &&
                f.keysWritten.includes(RULES_SECTION_LEDGER_KEY),
            )
          ) {
            entry.files.push({
              path: r.path,
              keysWritten: [RULES_SECTION_LEDGER_KEY],
            });
          }
        }
        await upsertPluginLedgerEntry(entry, { homedir: options.homedir });
      }
    }
  }

  const report = await doctorPlatform(id, {
    homedir: options.homedir,
    repoRoot: isProjectLevel ? options.repoRoot : undefined,
    skipVerifyCommand: true,
  });

  let roundtrip: PlatformSetupResult['roundtrip'];
  if (!options.noRoundtrip && !options.dryRun) {
    const check = await selfCheck({
      cliEntry: options.cliEntry,
      vault: ctx.vault.root,
    });
    roundtrip = {
      ok: check.ok,
      tools: check.tools.length,
      error: check.error,
    };
  }

  return {
    id,
    installed: !install.dryRun,
    mcpTargets: install.mcpResults.map((r) => ({
      targetPath: r.targetPath,
      wrote: r.wrote,
    })),
    rules,
    doctorOk: report.ok,
    roundtrip,
  };
}

/**
 * Upsert the marked KMind protocol section into repo AGENTS.md / CLAUDE.md
 * (created with the section only when absent).
 */
async function injectRuleSections(
  repoRoot: string,
): Promise<Array<{ path: string; action: string }>> {
  const templateRoot = await findProjectContextTemplateRoot();
  const out: Array<{ path: string; action: string }> = [];
  const targets = [
    { dest: 'AGENTS.md', sectionFile: 'AGENTS.kmind-section.md' },
    { dest: 'CLAUDE.md', sectionFile: 'CLAUDE.kmind-section.md' },
  ] as const;
  for (const t of targets) {
    const dest = path.join(repoRoot, t.dest);
    const section = await fs.readFile(
      path.join(templateRoot, t.sectionFile),
      'utf8',
    );
    let existing = '';
    let existed = true;
    try {
      existing = await fs.readFile(dest, 'utf8');
    } catch {
      existed = false;
    }
    const { next, action } = upsertKmindSection(
      existed ? existing : '',
      section,
    );
    if (!existed || action !== 'section_unchanged') {
      await fs.writeFile(dest, next, 'utf8');
    }
    out.push({ path: dest, action: existed ? action : 'created' });
  }
  return out;
}
