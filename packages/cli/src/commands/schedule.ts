import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  assertValidCron,
  cronMatches,
  createLogger,
  loadScheduleConfig,
  loadScheduleState,
  loadEvolutionQueue,
  markRunFinish,
  markRunStart,
  minuteSlot,
  nextCron,
  loadPlatformRegistry,
  runEvolutionScan,
  runPlatformMaintenance,
  runProjectOrganize,
  runIngest,
  createLlmClient,
  resolveLlmConfigOptional,
  buildExperienceDigest,
  runExperienceMine,
  saveScheduleState,
  schedulePidPath,
  installScheduleEntry,
  uninstallScheduleEntry,
  listScheduleRegistry,
  SCHEDULE_JOB_IDS,
  resolvePersonalVaultRoot,
  resolveVaultRoot,
  findProjectVault,
  scheduleRegistryPath,
  type ScheduleJobId,
  type PlatformMaintenanceResult,
} from '@kmind/core';
import { KMindError, type KMindConfig } from '@kmind/shared';
import type { AppContext } from '../context.js';
import { success } from '../exit.js';
import { resolveCliEntry } from './adapters.js';

const log = createLogger('schedule');

/**
 * List platforms (descriptor ids) with cron, next fire, and last run.
 * Reads config through `loadScheduleConfig`, which migrates the legacy
 * `adapters:` schedule block to `platforms:` once on first access.
 */
export async function cmdScheduleList(ctx: AppContext): Promise<void> {
  const config = await loadScheduleConfig(ctx.vault);
  const state = await loadScheduleState(ctx.vault);
  const platformIds = await listRegistryPlatformIds();
  const now = new Date();
  const rows = [];
  for (const id of platformIds) {
    const entry = config.platforms[id];
    const cron = entry?.schedule?.trim() || null;
    const enabled = entry?.enabled !== false;
    let next: string | null = null;
    if (cron && enabled) {
      try {
        const n = nextCron(cron, now);
        next = n ? n.toISOString() : null;
      } catch {
        next = null;
      }
    }
    const run = state.runs[id];
    rows.push({
      platform: id,
      enabled,
      cron,
      next,
      lastSlot: run?.lastSlot ?? null,
      lastFinishedAt: run?.lastFinishedAt ?? null,
      lastOk: run?.lastOk ?? null,
      lastError: run?.lastError ?? null,
    });
  }
  success(
    {
      scheduleEnabled: config.schedule.enabled,
      tickSeconds: config.schedule.tickSeconds,
      platforms: rows,
    },
    ctx.json,
  );
}

/**
 * Set per-platform cron in config.yaml.
 */
export async function cmdScheduleSet(
  ctx: AppContext,
  platformId: string,
  cron: string,
): Promise<void> {
  ensureKnownPlatform(await listRegistryPlatformIds(), platformId);
  assertValidCron(cron);
  const config = await loadScheduleConfig(ctx.vault);
  const prev = config.platforms[platformId] ?? {
    enabled: true,
    config: {},
  };
  config.platforms[platformId] = {
    ...prev,
    enabled: prev.enabled !== false,
    schedule: cron.trim(),
    config: prev.config ?? {},
  };
  await ctx.vault.saveConfig(config);
  success(
    { platform: platformId, schedule: cron.trim(), saved: true },
    ctx.json,
  );
}

/**
 * Clear per-platform cron.
 */
export async function cmdScheduleUnset(
  ctx: AppContext,
  platformId: string,
): Promise<void> {
  ensureKnownPlatform(await listRegistryPlatformIds(), platformId);
  const config = await loadScheduleConfig(ctx.vault);
  const prev = config.platforms[platformId];
  if (!prev) {
    success({ platform: platformId, schedule: null, saved: true }, ctx.json);
    return;
  }
  config.platforms[platformId] = {
    enabled: prev.enabled !== false,
    config: prev.config ?? {},
  };
  await ctx.vault.saveConfig(config);
  success({ platform: platformId, schedule: null, saved: true }, ctx.json);
}

/**
 * Run maintenance now for one or all scheduled platforms.
 */
export async function cmdScheduleRun(
  ctx: AppContext,
  options: { platform?: string; force?: boolean; homedir?: string },
): Promise<void> {
  const payload = await executeScheduleRun(ctx, options);
  success(payload, ctx.json);
}

/**
 * Start schedule loop. With `daemon: true`, detach a background worker and print pid.
 */
export async function cmdScheduleStart(
  ctx: AppContext,
  options: { daemon?: boolean; vaultOpt?: string } = {},
): Promise<void> {
  if (options.daemon) {
    await startScheduleDaemonDetached(ctx, options.vaultOpt);
    return;
  }
  await runScheduleForegroundLoop(ctx);
}

/**
 * Detach `kmind schedule start` (foreground worker) and print pid.
 */
async function startScheduleDaemonDetached(
  ctx: AppContext,
  vaultOpt?: string,
): Promise<void> {
  const pidFile = schedulePidPath(ctx.vault);
  const logFile = path.join(ctx.vault.auditDir, 'schedule.log');
  await fs.mkdir(ctx.vault.auditDir, { recursive: true });

  const existingPid = await readPidFile(pidFile);
  if (existingPid !== null && isPidAlive(existingPid)) {
    success(
      {
        started: false,
        running: true,
        pid: existingPid,
        message: 'Schedule daemon already running',
        pidFile,
        logFile,
      },
      ctx.json,
    );
    return;
  }

  const cli = resolveCliEntry();
  const args = [
    cli,
    ...(vaultOpt ? ['--vault', vaultOpt] : []),
    'schedule',
    'start',
  ];
  const logFd = await fs.open(logFile, 'a');
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: ['ignore', logFd.fd, logFd.fd],
    env: process.env,
  });
  await logFd.close();

  if (child.pid == null) {
    throw new KMindError('Failed to spawn schedule daemon', {
      category: 'CONFIG_ERROR',
      severity: 'high',
      retryable: true,
      suggestion: 'Check node binary and CLI path',
    });
  }

  await fs.writeFile(pidFile, `${child.pid}\n`, 'utf8');
  child.unref();

  await sleep(400);
  if (!isPidAlive(child.pid)) {
    const tail = await readLogTail(logFile);
    throw new KMindError('Schedule daemon exited immediately', {
      category: 'CONFIG_ERROR',
      severity: 'high',
      retryable: true,
      suggestion: tail || `Inspect ${logFile}`,
    });
  }

  // Plain pid line for scripts; structured payload with --json.
  if (ctx.json) {
    success(
      {
        started: true,
        pid: child.pid,
        pidFile,
        logFile,
        hint: 'Use `kmind schedule stop` to shut down',
      },
      true,
    );
  } else {
    process.stdout.write(`${child.pid}\n`);
  }
}

/**
 * Foreground loop: poll cron and run due adapters (used by start and daemon worker).
 */
async function runScheduleForegroundLoop(ctx: AppContext): Promise<void> {
  const pidFile = schedulePidPath(ctx.vault);
  await fs.mkdir(ctx.vault.auditDir, { recursive: true });
  const existingPid = await readPidFile(pidFile);
  if (
    existingPid !== null &&
    existingPid !== process.pid &&
    isPidAlive(existingPid)
  ) {
    throw new KMindError('Schedule daemon already running', {
      category: 'CONFIG_ERROR',
      severity: 'medium',
      retryable: false,
      suggestion: 'Run `kmind schedule stop` or `kmind schedule status`',
    });
  }
  await fs.writeFile(pidFile, `${process.pid}\n`, 'utf8');
  const state = await loadScheduleState(ctx.vault);
  state.daemonStartedAt = new Date().toISOString();
  await saveScheduleState(ctx.vault, state);

  let busy = false;
  let stopped = false;
  let tickSeconds = (await ctx.vault.getConfig()).schedule.tickSeconds;

  const shutdown = async (signal: string) => {
    if (stopped) return;
    stopped = true;
    log.info('stopping', { signal });
    try {
      const current = await readPidFile(pidFile);
      if (current === process.pid) await fs.unlink(pidFile);
    } catch {
      /* ignore */
    }
    ctx.store.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  log.info('daemon started', { pid: process.pid, pidFile, tickSeconds });
  if (!ctx.json) {
    process.stdout.write(
      `kmind schedule daemon running (pid ${process.pid}). Ctrl+C to stop.\n` +
        `Does not bypass Session dual-gate.\n`,
    );
  }

  const tick = async () => {
    if (stopped || busy) return;
    const config = await ctx.vault.getConfig();
    tickSeconds = config.schedule.tickSeconds;
    if (!config.schedule.enabled) {
      log.debug('schedule.enabled=false, skip tick');
      return;
    }
    busy = true;
    try {
      const payload = await executeScheduleRun(ctx, { force: false });
      if (payload.ran.length > 0) {
        log.info('tick ran', {
          platforms: payload.ran.map((r) => r.platform),
        });
      }
      // Standalone evolution scan on healthCheck.schedule when no platform ran.
      if (
        config.schedule.evolutionScan !== false &&
        !payload.evolution?.scanned
      ) {
        const cron = config.healthCheck.schedule?.trim();
        if (cron) {
          try {
            assertValidCron(cron);
            const now = new Date();
            const slot = minuteSlot(now);
            const state = await loadScheduleState(ctx.vault);
            const evoSlot = state.runs['__evolution__']?.lastSlot;
            if (cronMatches(cron, now) && evoSlot !== slot) {
              await markRunStart(ctx.vault, '__evolution__', slot);
              try {
                const scan = await runEvolutionScan(ctx.vault, ctx.store);
                await markRunFinish(ctx.vault, '__evolution__', true);
                log.info('evolution cron scan ok', {
                  open: scan.queue.summary.open,
                });
              } catch (err) {
                const message =
                  err instanceof Error ? err.message : String(err);
                await markRunFinish(ctx.vault, '__evolution__', false, message);
                log.error('evolution cron scan failed', { error: message });
              }
            }
          } catch {
            /* invalid cron — skip */
          }
        }
      }

      // Personal experience: mine git repos + daily digest (personal vault).
      if (config.experience?.enabled !== false) {
        const mineCron = config.experience?.mine?.schedule?.trim();
        if (
          mineCron &&
          config.experience?.mine?.enabled !== false &&
          (config.experience?.mine?.repos?.length ?? 0) > 0
        ) {
          try {
            assertValidCron(mineCron);
            const now = new Date();
            const slot = minuteSlot(now);
            const state = await loadScheduleState(ctx.vault);
            const mineSlot = state.runs['__experience_mine__']?.lastSlot;
            if (cronMatches(mineCron, now) && mineSlot !== slot) {
              await markRunStart(ctx.vault, '__experience_mine__', slot);
              try {
                const report = await runExperienceMine(ctx.vault, {
                  store: ctx.store,
                  registry: ctx.registry,
                  evolver: ctx.evolver,
                  assetTypes: ctx.assetTypes,
                });
                await markRunFinish(ctx.vault, '__experience_mine__', true);
                log.info('experience mine ok', {
                  draftsCreated: report.draftsCreated,
                  unitsScanned: report.unitsScanned,
                });
              } catch (err) {
                const message =
                  err instanceof Error ? err.message : String(err);
                await markRunFinish(
                  ctx.vault,
                  '__experience_mine__',
                  false,
                  message,
                );
                log.error('experience mine failed', { error: message });
              }
            }
          } catch {
            /* invalid mine cron */
          }
        }

        const digestCron = config.experience?.digest?.schedule?.trim();
        if (digestCron) {
          try {
            assertValidCron(digestCron);
            const now = new Date();
            const slot = minuteSlot(now);
            const state = await loadScheduleState(ctx.vault);
            const digestSlot = state.runs['__experience_digest__']?.lastSlot;
            if (cronMatches(digestCron, now) && digestSlot !== slot) {
              await markRunStart(ctx.vault, '__experience_digest__', slot);
              try {
                const digest = await buildExperienceDigest(
                  ctx.vault,
                  ctx.store,
                );
                await markRunFinish(ctx.vault, '__experience_digest__', true);
                log.info('experience digest ok', {
                  date: digest.date,
                  openCandidates: digest.summary.openCandidates,
                });
              } catch (err) {
                const message =
                  err instanceof Error ? err.message : String(err);
                await markRunFinish(
                  ctx.vault,
                  '__experience_digest__',
                  false,
                  message,
                );
                log.error('experience digest failed', { error: message });
              }
            }
          } catch {
            /* invalid digest cron */
          }
        }
      }
    } catch (err) {
      log.error('tick failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      busy = false;
    }
  };

  await tick();

  await new Promise<void>((resolve) => {
    const loop = () => {
      if (stopped) {
        resolve();
        return;
      }
      setTimeout(() => {
        void tick().finally(() => loop());
      }, tickSeconds * 1000);
    };
    loop();
  });
}

/**
 * Stop daemon via PID file.
 */
export async function cmdScheduleStop(ctx: AppContext): Promise<void> {
  const pidFile = schedulePidPath(ctx.vault);
  let pid: number | null = null;
  try {
    pid = Number((await fs.readFile(pidFile, 'utf8')).trim());
  } catch {
    success({ stopped: false, reason: 'no pid file' }, ctx.json);
    return;
  }
  if (!Number.isInteger(pid) || pid <= 0) {
    await fs.unlink(pidFile).catch(() => undefined);
    success({ stopped: false, reason: 'invalid pid file' }, ctx.json);
    return;
  }
  try {
    process.kill(pid, 0);
  } catch {
    await fs.unlink(pidFile).catch(() => undefined);
    success({ stopped: false, reason: 'process not running', pid }, ctx.json);
    return;
  }
  process.kill(pid, 'SIGTERM');
  success({ stopped: true, pid }, ctx.json);
}

/**
 * Daemon + schedule status snapshot.
 */
export async function cmdScheduleStatus(ctx: AppContext): Promise<void> {
  const config = await loadScheduleConfig(ctx.vault);
  const state = await loadScheduleState(ctx.vault);
  const platformIds = await listRegistryPlatformIds();
  const pidFile = schedulePidPath(ctx.vault);
  let pid: number | null = null;
  let alive = false;
  try {
    pid = Number((await fs.readFile(pidFile, 'utf8')).trim());
    alive = isPidAlive(pid);
  } catch {
    pid = null;
  }
  const now = new Date();
  const nextDue = [];
  for (const id of platformIds) {
    const cron = config.platforms[id]?.schedule?.trim();
    if (!cron || config.platforms[id]?.enabled === false) continue;
    try {
      const n = nextCron(cron, now);
      nextDue.push({
        platform: id,
        cron,
        next: n?.toISOString() ?? null,
      });
    } catch {
      nextDue.push({
        platform: id,
        cron,
        next: null,
        invalid: true,
      });
    }
  }
  const evo = await loadEvolutionQueue(ctx.vault);
  success(
    {
      daemon: { pid, alive, startedAt: state.daemonStartedAt ?? null },
      schedule: config.schedule,
      nextDue,
      runs: state.runs,
      evolution: {
        scannedAt: evo.scannedAt,
        summary: evo.summary,
        openPreview: evo.items
          .filter((i) => i.status === 'open')
          .slice(0, 10)
          .map((i) => ({
            id: i.id,
            severity: i.severity,
            source: i.source,
            code: i.code,
            message: i.message,
            project: i.project,
            assetId: i.assetId,
          })),
      },
    },
    ctx.json,
  );
}

interface RunPayload {
  slot: string;
  force: boolean;
  ran: Array<{
    platform: string;
    ok: boolean;
    error?: string;
    result?: PlatformMaintenanceResult;
  }>;
  evolution?: {
    scanned: boolean;
    open: number;
    high: number;
    path?: string;
    error?: string;
  };
  note: string;
}

/**
 * One daemon tick for a vault, limited to registry job ids.
 */
export async function runVaultScheduleTick(
  ctx: AppContext,
  jobs: ScheduleJobId[],
): Promise<void> {
  const want = new Set(jobs);
  const config = await ctx.vault.getConfig();
  if (!config.schedule.enabled) {
    log.debug('schedule.enabled=false, skip tick', { vault: ctx.vault.root });
    return;
  }

  if (want.has('organize')) {
    await runOrganizeJobTick(ctx);
  }

  if (want.has('ingest')) {
    await runIngestJobTick(ctx);
  }

  if (
    want.has('experience_mine') ||
    want.has('experience_digest')
  ) {
    if (config.experience?.enabled === false) {
      return;
    }
    if (want.has('experience_mine')) {
      await runExperienceMineJobTick(ctx);
    }
    if (want.has('experience_digest')) {
      await runExperienceDigestJobTick(ctx);
    }
  }
}

async function runOrganizeJobTick(ctx: AppContext): Promise<void> {
  const config = await ctx.vault.getConfig();
  const organizeMode = config.organize?.mode ?? 'off';
  if (organizeMode === 'off') return;

  const organizeCron = config.organize?.schedule?.trim();
  if (!organizeCron) return;
  try {
    assertValidCron(organizeCron);
    const now = new Date();
    const slot = minuteSlot(now);
    const state = await loadScheduleState(ctx.vault);
    const organizeSlot = state.runs['__organize__']?.lastSlot;
    if (!cronMatches(organizeCron, now) || organizeSlot === slot) return;

    await markRunStart(ctx.vault, '__organize__', slot);
    try {
      const llmResolved = resolveLlmConfigOptional(
        config,
        {},
        process.env,
      );
      const report = await runProjectOrganize(
        ctx.vault,
        {
          store: ctx.store,
          registry: ctx.registry,
          evolver: ctx.evolver,
          assetTypes: ctx.assetTypes,
          llm: llmResolved ? createLlmClient(llmResolved) : null,
          llmConfig: llmResolved ?? undefined,
        },
        { mode: organizeMode },
      );
      await markRunFinish(ctx.vault, '__organize__', true);
      log.info('organize ok', {
        vault: ctx.vault.root,
        mode: report.mode,
        effectiveMode: report.effectiveMode,
        evolutionOpen: report.evolution.open,
        degraded: report.degradedFromAuto ?? false,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await markRunFinish(ctx.vault, '__organize__', false, message);
      log.error('organize failed', { vault: ctx.vault.root, error: message });
    }
  } catch {
    /* invalid organize cron */
  }
}

async function runIngestJobTick(ctx: AppContext): Promise<void> {
  const config = await ctx.vault.getConfig();
  if (!config.ingest.enabled || config.ingest.policy === 'off') return;
  const ingestCron = config.ingest.schedule?.trim();
  if (!ingestCron) return;
  try {
    assertValidCron(ingestCron);
    const now = new Date();
    const slot = minuteSlot(now);
    const state = await loadScheduleState(ctx.vault);
    const ingestSlot = state.runs.__ingest__?.lastSlot;
    if (!cronMatches(ingestCron, now) || ingestSlot === slot) return;

    await markRunStart(ctx.vault, '__ingest__', slot);
    try {
      const report = await runIngest(ctx.vault, {
        sources: config.ingest.sources,
        policy: config.ingest.policy,
        minMessages: config.ingest.minMessages,
        maxPerRun: config.ingest.maxPerRun,
        autoReview: config.ingest.autoReview,
      });
      await markRunFinish(ctx.vault, '__ingest__', true);
      log.info('ingest ok', {
        vault: ctx.vault.root,
        ingested: report.ingested,
        effectivePolicy: report.effectivePolicy,
        degraded: report.degradedFromAuto ?? false,
        skipped: report.skipped.length,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await markRunFinish(ctx.vault, '__ingest__', false, message);
      log.error('ingest failed', { vault: ctx.vault.root, error: message });
    }
  } catch {
    log.error('ingest cron invalid', {
      vault: ctx.vault.root,
      cron: ingestCron,
    });
  }
}

async function runExperienceMineJobTick(ctx: AppContext): Promise<void> {
  const config = await ctx.vault.getConfig();
  const mineCron = config.experience?.mine?.schedule?.trim();
  if (
    !mineCron ||
    config.experience?.mine?.enabled === false ||
    (config.experience?.mine?.repos?.length ?? 0) === 0
  ) {
    return;
  }
  try {
    assertValidCron(mineCron);
    const now = new Date();
    const slot = minuteSlot(now);
    const state = await loadScheduleState(ctx.vault);
    const mineSlot = state.runs['__experience_mine__']?.lastSlot;
    if (!cronMatches(mineCron, now) || mineSlot === slot) return;

    await markRunStart(ctx.vault, '__experience_mine__', slot);
    try {
      const report = await runExperienceMine(ctx.vault, {
        store: ctx.store,
        registry: ctx.registry,
        evolver: ctx.evolver,
        assetTypes: ctx.assetTypes,
      });
      await markRunFinish(ctx.vault, '__experience_mine__', true);
      log.info('experience mine ok', {
        vault: ctx.vault.root,
        draftsCreated: report.draftsCreated,
        unitsScanned: report.unitsScanned,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await markRunFinish(ctx.vault, '__experience_mine__', false, message);
      log.error('experience mine failed', { vault: ctx.vault.root, error: message });
    }
  } catch {
    /* invalid mine cron */
  }
}

async function runExperienceDigestJobTick(ctx: AppContext): Promise<void> {
  const config = await ctx.vault.getConfig();
  const digestCron = config.experience?.digest?.schedule?.trim();
  if (!digestCron) return;
  try {
    assertValidCron(digestCron);
    const now = new Date();
    const slot = minuteSlot(now);
    const state = await loadScheduleState(ctx.vault);
    const digestSlot = state.runs['__experience_digest__']?.lastSlot;
    if (!cronMatches(digestCron, now) || digestSlot === slot) return;

    await markRunStart(ctx.vault, '__experience_digest__', slot);
    try {
      const digest = await buildExperienceDigest(ctx.vault, ctx.store);
      await markRunFinish(ctx.vault, '__experience_digest__', true);
      log.info('experience digest ok', {
        vault: ctx.vault.root,
        date: digest.date,
        openCandidates: digest.summary.openCandidates,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await markRunFinish(ctx.vault, '__experience_digest__', false, message);
      log.error('experience digest failed', {
        vault: ctx.vault.root,
        error: message,
      });
    }
  } catch {
    /* invalid digest cron */
  }
}

/**
 * List registered cross-vault schedules (`~/.kmind/schedules.yaml`).
 */
export async function cmdScheduleRegistryList(ctx: AppContext): Promise<void> {
  const registry = await listScheduleRegistry();
  success(
    {
      registryPath: scheduleRegistryPath(),
      version: registry.version,
      entries: registry.entries,
      allowedJobs: SCHEDULE_JOB_IDS,
    },
    ctx.json,
  );
}

/**
 * Resolve vault path for schedule registry install (`project` | `personal` | path).
 */
export async function resolveScheduleVaultPath(
  vaultOpt: string | undefined,
  cwd: string = process.cwd(),
): Promise<string> {
  const raw = vaultOpt?.trim();
  if (!raw || raw === 'personal') {
    return resolvePersonalVaultRoot();
  }
  if (raw === 'project') {
    const project = await findProjectVault(cwd);
    if (!project) {
      throw new KMindError('No project vault in cwd or parents', {
        category: 'CONFIG_ERROR',
        severity: 'high',
        retryable: true,
        suggestion: 'cd into a repo with .kmind-knowledge or pass --vault <path>',
      });
    }
    return project;
  }
  return resolveVaultRoot({ explicit: raw, cwd });
}

/**
 * Register vault jobs in machine-local schedules.yaml.
 */
export async function cmdScheduleRegistryInstall(
  ctx: AppContext,
  options: { vault?: string; jobs: ScheduleJobId[]; cwd?: string },
): Promise<void> {
  const jobs = parseScheduleJobs(options.jobs);
  const vaultPath = await resolveScheduleVaultPath(options.vault, options.cwd);
  const result = await installScheduleEntry(vaultPath, jobs);
  success(
    {
      installed: true,
      vault: vaultPath,
      jobs,
      merged: result.merged,
      registryPath: result.path,
      entries: result.registry.entries,
    },
    ctx.json,
  );
}

/**
 * Remove vault jobs from schedules.yaml.
 */
export async function cmdScheduleRegistryUninstall(
  ctx: AppContext,
  options: { vault?: string; jobs?: ScheduleJobId[]; cwd?: string },
): Promise<void> {
  const vaultPath = await resolveScheduleVaultPath(options.vault, options.cwd);
  const jobs = options.jobs?.length ? parseScheduleJobs(options.jobs) : undefined;
  const result = await uninstallScheduleEntry(vaultPath, jobs);
  success(
    {
      removed: result.removed,
      vault: vaultPath,
      jobs: jobs ?? null,
      registryPath: result.path,
      entries: result.registry.entries,
    },
    ctx.json,
  );
}

function parseScheduleJobs(raw: string[]): ScheduleJobId[] {
  if (!raw.length) {
    throw new KMindError('At least one --jobs value is required', {
      category: 'CONFIG_ERROR',
      severity: 'high',
      retryable: true,
      suggestion: `kmind schedule install --jobs ${SCHEDULE_JOB_IDS.join(' --jobs ')}`,
    });
  }
  const allowed = new Set<string>(SCHEDULE_JOB_IDS);
  const out: ScheduleJobId[] = [];
  for (const item of raw) {
    const job = item.trim();
    if (!allowed.has(job)) {
      throw new KMindError(`Unknown schedule job: ${job}`, {
        category: 'CONFIG_ERROR',
        severity: 'medium',
        retryable: true,
        suggestion: `Allowed: ${SCHEDULE_JOB_IDS.join(', ')}`,
      });
    }
    out.push(job as ScheduleJobId);
  }
  return out;
}

/**
 * Shared runner for CLI `run` and daemon ticks. Maintenance is descriptor
 * driven: targets come from the platform registry, cron entries from
 * `config.platforms` (legacy `adapters:` migrated once on read).
 */
export async function executeScheduleRun(
  ctx: AppContext,
  options: { platform?: string; force?: boolean; homedir?: string } = {},
): Promise<RunPayload> {
  const config = await loadScheduleConfig(ctx.vault);
  const state = await loadScheduleState(ctx.vault);
  const platformIds = await listRegistryPlatformIds(options.homedir);
  const now = new Date();
  const slot = minuteSlot(now);
  const targets = resolveTargets(platformIds, config, state, options, now, slot);

  const results: RunPayload['ran'] = [];
  for (const id of targets) {
    await markRunStart(ctx.vault, id, slot);
    try {
      const result = await runPlatformMaintenance(
        ctx.vault,
        {
          sqlite: ctx.store,
          registry: ctx.registry,
          evolver: ctx.evolver,
          assetTypes: ctx.assetTypes,
          homedir: options.homedir,
        },
        id,
      );
      await markRunFinish(ctx.vault, id, true);
      results.push({ platform: id, ok: true, result });
      log.info('maintenance ok', {
        platform: id,
        durationMs: result.durationMs,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await markRunFinish(ctx.vault, id, false, message);
      results.push({ platform: id, ok: false, error: message });
      log.error('maintenance failed', { platform: id, error: message });
    }
  }

  let evolution: RunPayload['evolution'];
  const shouldScan =
    config.schedule.evolutionScan !== false &&
    (results.some((r) => r.ok) || Boolean(options.force));
  if (shouldScan) {
    try {
      const scan = await runEvolutionScan(ctx.vault, ctx.store);
      evolution = {
        scanned: true,
        open: scan.queue.summary.open,
        high: scan.queue.summary.high,
        path: scan.path,
      };
      log.info('evolution scan ok', {
        open: scan.queue.summary.open,
        high: scan.queue.summary.high,
      });
    } catch (err) {
      evolution = {
        scanned: false,
        open: 0,
        high: 0,
        error: err instanceof Error ? err.message : String(err),
      };
      log.error('evolution scan failed', { error: evolution.error });
    }
  }

  return {
    slot,
    force: Boolean(options.force),
    ran: results,
    evolution,
    note: 'Session dual-gate unchanged: sessions/ do not become knowledge unless compileSessions+env. Evolution queue is diagnosis-only (no auto-capture).',
  };
}

/**
 * Platform ids from the descriptor registry (builtins + `~/.kmind/platforms`
 * overlays); the schedule targets are exactly this list.
 */
async function listRegistryPlatformIds(homedir?: string): Promise<string[]> {
  const descriptors = await loadPlatformRegistry({ homedir });
  return descriptors.map((d) => d.id);
}

function ensureKnownPlatform(platformIds: string[], id: string): void {
  if (!platformIds.includes(id)) {
    throw new KMindError(`Unknown platform: ${id}`, {
      category: 'ADAPTER_ERROR',
      severity: 'medium',
      retryable: false,
      suggestion:
        'Run `kmind plugin list` to see platforms; install with `kmind setup agent <id>`',
    });
  }
}

function resolveTargets(
  platformIds: string[],
  config: KMindConfig,
  state: Awaited<ReturnType<typeof loadScheduleState>>,
  options: { platform?: string; force?: boolean },
  now: Date,
  slot: string,
): string[] {
  const names = options.platform
    ? [options.platform]
    : platformIds;

  const out: string[] = [];
  for (const name of names) {
    ensureKnownPlatform(platformIds, name);
    const entry = config.platforms[name];
    if (entry?.enabled === false) continue;
    const cron = entry?.schedule?.trim();

    if (options.force) {
      if (options.platform) {
        out.push(name);
        continue;
      }
      if (!cron) continue;
      assertValidCron(cron);
      out.push(name);
      continue;
    }

    if (!cron) continue;
    assertValidCron(cron);
    if (!cronMatches(cron, now)) continue;
    if (state.runs[name]?.lastSlot === slot) continue;
    out.push(name);
  }
  return out;
}

async function readPidFile(pidFile: string): Promise<number | null> {
  try {
    const pid = Number((await fs.readFile(pidFile, 'utf8')).trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function readLogTail(logFile: string, max = 800): Promise<string> {
  try {
    const raw = await fs.readFile(logFile, 'utf8');
    return raw.slice(-max).trim();
  } catch {
    return '';
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
