import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  clearAgentHealthFile,
  collectAgentHealth,
  createVault,
  daemonPidPath,
  evaluateRecentRecall,
  findProjectVault,
  loadEvolutionQueue,
  loadScheduleRegistry,
  resolvePersonalVaultRoot,
  scheduleRegistryPath,
  writeAgentHealthFile,
  type AgentHealthReport,
} from '@kmind/core';
import type { AppContext } from '../context.js';
import { success } from '../exit.js';
import { badgeFail, badgeOk, hint, muted, style } from '../style.js';

export interface DoctorCheck {
  id: string;
  ok: boolean;
  detail: string;
  fix?: string;
}

/**
 * Dual-vault readiness checklist with fix hints.
 */
export async function cmdDoctor(ctx: AppContext): Promise<void> {
  const checks: DoctorCheck[] = [];
  const config = await ctx.vault.getConfig();
  const project =
    config.defaultProject && config.defaultProject !== 'global'
      ? config.defaultProject
      : undefined;

  checks.push(await checkPersonalVault());
  checks.push(await checkMineRepos());
  checks.push(await checkScheduleRegistry());
  checks.push(await checkDaemon());
  checks.push(
    await checkRecentRecall(ctx.vault.auditDir, project, config.recall.windowHours),
  );
  checks.push(await checkCoverageOpen(ctx));

  const payload = {
    ok: checks.every((c) => c.ok),
    checks,
    registryPath: scheduleRegistryPath(),
    vault: ctx.vault.root,
  };

  if (ctx.json) {
    success(payload, true);
    return;
  }
  for (const row of checks) {
    const mark = row.ok ? badgeOk() : badgeFail();
    const id = row.ok ? style.dim(row.id) : style.bold(row.id);
    process.stdout.write(`${mark} ${id}: ${row.detail}\n`);
    if (!row.ok && row.fix) {
      process.stdout.write(`      ${hint(`fix: ${row.fix}`)}\n`);
    }
  }
  const overall = payload.ok
    ? style.green('ready')
    : style.red('issues found');
  process.stdout.write(
    `\nOverall: ${overall} ${muted(`(vault=${ctx.vault.root})`)}\n`,
  );
}

/**
 * One-shot Agent diagnosis. Does not require a ready vault context.
 */
export async function cmdDoctorAgent(options: {
  json?: boolean;
  platform?: string;
  cwd?: string;
  writeHealth?: boolean;
}): Promise<AgentHealthReport> {
  const cwd = options.cwd ?? process.cwd();
  const report = await collectAgentHealth({
    cwd,
    platform: options.platform,
  });
  if (options.writeHealth) {
    const vaultRoot = await findProjectVault(cwd);
    if (vaultRoot) {
      if (report.ok) {
        await clearAgentHealthFile(vaultRoot);
      } else {
        await writeAgentHealthFile(vaultRoot, report);
      }
    }
  }
  if (options.json) {
    success(report, true);
    return report;
  }
  if (report.issues.length === 0) {
    process.stdout.write(
      `${badgeOk()} agent: ready ${muted(`(repo=${report.repoRoot})`)}\n`,
    );
    return report;
  }
  for (const issue of report.issues) {
    process.stdout.write(`${badgeFail()} ${style.bold(issue.code)}: ${issue.message}\n`);
    process.stdout.write(`      ${hint(`fix: ${issue.fix}`)}\n`);
  }
  process.stdout.write(
    `\nOverall: ${style.red('issues found')} ${muted(`(repo=${report.repoRoot})`)}\n`,
  );
  return report;
}

async function checkPersonalVault(): Promise<DoctorCheck> {
  try {
    const root = await resolvePersonalVaultRoot();
    const vault = createVault(root);
    const exists = await vault.exists();
    return {
      id: 'personal_vault',
      ok: exists,
      detail: exists ? root : `missing at ${root}`,
      fix: exists ? undefined : 'kmind experience init',
    };
  } catch (err) {
    return {
      id: 'personal_vault',
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
      fix: 'kmind experience init',
    };
  }
}

async function checkMineRepos(): Promise<DoctorCheck> {
  try {
    const root = await resolvePersonalVaultRoot();
    const vault = createVault(root);
    if (!(await vault.exists())) {
      return {
        id: 'experience_mine_repos',
        ok: false,
        detail: 'personal vault missing',
        fix: 'kmind experience init',
      };
    }
    const config = await vault.getConfig();
    const count = config.experience?.mine?.repos?.length ?? 0;
    const enabled = config.experience?.mine?.enabled !== false;
    const ok = enabled && count > 0;
    return {
      id: 'experience_mine_repos',
      ok,
      detail: `enabled=${enabled} repos=${count}`,
      fix: ok
        ? undefined
        : 'kmind init --project（登记来源）或编辑 personal config experience.mine.repos',
    };
  } catch (err) {
    return {
      id: 'experience_mine_repos',
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
      fix: 'kmind experience init',
    };
  }
}

async function checkScheduleRegistry(): Promise<DoctorCheck> {
  const registry = await loadScheduleRegistry();
  const count = registry.entries.length;
  return {
    id: 'schedule_registry',
    ok: count > 0,
    detail: `${count} entr${count === 1 ? 'y' : 'ies'} @ ${scheduleRegistryPath()}`,
    fix:
      count > 0
        ? undefined
        : 'kmind schedule install --vault project --jobs organize && kmind schedule install --vault personal --jobs experience_mine experience_digest',
  };
}

async function checkDaemon(): Promise<DoctorCheck> {
  const pidFile = daemonPidPath();
  let pid: number | null = null;
  let alive = false;
  try {
    pid = Number((await fs.readFile(pidFile, 'utf8')).trim());
    alive = Number.isInteger(pid) && pid > 0 && isPidAlive(pid);
  } catch {
    pid = null;
  }

  let plist = false;
  if (process.platform === 'darwin') {
    const plistPath = path.join(
      process.env.HOME ?? '',
      'Library',
      'LaunchAgents',
      'com.kmind.daemon.plist',
    );
    try {
      await fs.access(plistPath);
      plist = true;
    } catch {
      plist = false;
    }
  }

  const ok = alive;
  return {
    id: 'daemon',
    ok,
    detail: `pid=${pid ?? 'none'} alive=${alive} launchAgent=${plist}`,
    fix: ok
      ? undefined
      : 'kmind daemon install && launchctl load -w ~/Library/LaunchAgents/com.kmind.daemon.plist (macOS) 或 kmind daemon start',
  };
}

async function checkRecentRecall(
  auditDir: string,
  project: string | undefined,
  windowHours: number,
): Promise<DoctorCheck> {
  if (!project) {
    return {
      id: 'recent_recall',
      ok: true,
      detail: 'skipped (no project default on active vault)',
    };
  }
  const windowMs = windowHours * 60 * 60 * 1000;
  const recent = await evaluateRecentRecall({
    auditDir,
    project,
    windowMs,
  });
  const ok = recent.status === 'hit' || recent.status === 'unknown';
  return {
    id: 'recent_recall',
    ok,
    detail: `${recent.status} (${recent.windowHours}h project=${project})`,
    fix:
      ok || recent.status !== 'miss'
        ? undefined
        : `kmind pack "<场景词>" --project ${project}`,
  };
}

async function checkCoverageOpen(ctx: AppContext): Promise<DoctorCheck> {
  const queue = await loadEvolutionQueue(ctx.vault);
  const open = queue.summary.open;
  const high = queue.summary.high;
  return {
    id: 'coverage_evolution_open',
    ok: open === 0,
    detail: `open=${open} high=${high}`,
    fix:
      open === 0
        ? undefined
        : 'kmind evolution list / kmind_evolution_queue refresh — 按待办深挖后 kmind coverage',
  };
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}