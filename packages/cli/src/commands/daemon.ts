import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  createLogger,
  daemonLogPath,
  daemonPidPath,
  loadScheduleRegistry,
  scheduleRegistryPath,
} from '@kmind/core';
import { KMindError } from '@kmind/shared';
import type { AppContext } from '../context.js';
import { resolveContext } from '../context.js';
import { success } from '../exit.js';
import { resolveCliEntry } from './adapters.js';
import { runVaultScheduleTick } from './schedule.js';

const log = createLogger('daemon');

/**
 * Foreground cross-vault daemon: poll each registry entry on a shared tick.
 */
export async function cmdDaemonStart(
  ctx: AppContext,
  options: { detach?: boolean } = {},
): Promise<void> {
  if (options.detach) {
    await startDaemonDetached(ctx);
    return;
  }
  await runDaemonForegroundLoop(ctx.json);
}

/**
 * Stop cross-vault daemon via ~/.kmind/daemon.pid.
 */
export async function cmdDaemonStop(ctx: AppContext): Promise<void> {
  const pidFile = daemonPidPath();
  let pid: number | null = null;
  try {
    pid = Number((await fs.readFile(pidFile, 'utf8')).trim());
  } catch {
    success({ stopped: false, reason: 'no pid file', pidFile }, ctx.json);
    return;
  }
  if (!Number.isInteger(pid) || pid <= 0) {
    await fs.unlink(pidFile).catch(() => undefined);
    success({ stopped: false, reason: 'invalid pid file', pidFile }, ctx.json);
    return;
  }
  if (!isPidAlive(pid)) {
    await fs.unlink(pidFile).catch(() => undefined);
    success({ stopped: false, reason: 'process not running', pid, pidFile }, ctx.json);
    return;
  }
  process.kill(pid, 'SIGTERM');
  success({ stopped: true, pid, pidFile }, ctx.json);
}

/**
 * Show registry path, registered vaults, and daemon PID liveness.
 */
export async function cmdDaemonStatus(ctx: AppContext): Promise<void> {
  const registry = await loadScheduleRegistry();
  const pidFile = daemonPidPath();
  const logFile = daemonLogPath();
  let pid: number | null = null;
  let alive = false;
  try {
    pid = Number((await fs.readFile(pidFile, 'utf8')).trim());
    alive = isPidAlive(pid);
  } catch {
    pid = null;
  }
  success(
    {
      registryPath: scheduleRegistryPath(),
      entries: registry.entries,
      daemon: { pid, alive, pidFile, logFile },
    },
    ctx.json,
  );
}

/**
 * Install OS service to run `kmind daemon start` (macOS LaunchAgent; Linux user unit).
 */
export async function cmdDaemonInstall(ctx: AppContext): Promise<void> {
  const platform = process.platform;
  if (platform === 'darwin') {
    const plistPath = path.join(
      osHome(),
      'Library',
      'LaunchAgents',
      'com.kmind.daemon.plist',
    );
    const cli = resolveCliEntry();
    const logFile = daemonLogPath();
    await fs.mkdir(path.dirname(plistPath), { recursive: true });
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.kmind.daemon</string>
  <key>ProgramArguments</key>
  <array>
    <string>${process.execPath}</string>
    <string>${cli}</string>
    <string>daemon</string>
    <string>start</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${logFile}</string>
  <key>StandardErrorPath</key>
  <string>${logFile}</string>
</dict>
</plist>
`;
    await fs.writeFile(plistPath, plist, 'utf8');
    let loaded = false;
    let loadError: string | undefined;
    try {
      const { spawnSync } = await import('node:child_process');
      // unload first so reinstall is idempotent
      spawnSync('launchctl', ['unload', '-w', plistPath], {
        encoding: 'utf8',
        timeout: 10_000,
      });
      const load = spawnSync('launchctl', ['load', '-w', plistPath], {
        encoding: 'utf8',
        timeout: 10_000,
      });
      if (load.status === 0) {
        spawnSync('launchctl', ['start', 'com.kmind.daemon'], {
          encoding: 'utf8',
          timeout: 10_000,
        });
        loaded = true;
      } else {
        loadError = (load.stderr || load.stdout || 'launchctl load failed').trim();
      }
    } catch (err) {
      loadError = err instanceof Error ? err.message : String(err);
    }
    success(
      {
        installed: true,
        platform,
        plistPath,
        logFile,
        loaded,
        loadError,
        manual: loaded
          ? ['kmind daemon status']
          : [
              `launchctl load -w ${plistPath}`,
              `launchctl start com.kmind.daemon`,
              'kmind daemon status',
            ],
      },
      ctx.json,
    );
    if (!ctx.json) {
      process.stdout.write(
        `Wrote ${plistPath}\n` +
          (loaded
            ? 'launchctl load/start succeeded. Check: kmind daemon status\n'
            : `Auto-load failed${loadError ? `: ${loadError}` : ''}\n` +
              `Load with: launchctl load -w ${plistPath}\n` +
              `Then: launchctl start com.kmind.daemon\n`),
      );
    }
    return;
  }

  if (platform === 'linux') {
    const unitDir = path.join(osHome(), '.config', 'systemd', 'user');
    const unitPath = path.join(unitDir, 'kmind-daemon.service');
    const cli = resolveCliEntry();
    const logFile = daemonLogPath();
    await fs.mkdir(unitDir, { recursive: true });
    const unit = `[Unit]
Description=KMind cross-vault schedule daemon
After=network.target

[Service]
Type=simple
ExecStart=${process.execPath} ${cli} daemon start
Restart=on-failure
StandardOutput=append:${logFile}
StandardError=append:${logFile}

[Install]
WantedBy=default.target
`;
    await fs.writeFile(unitPath, unit, 'utf8');
    let enabled = false;
    let enableError: string | undefined;
    try {
      const { spawnSync } = await import('node:child_process');
      spawnSync('systemctl', ['--user', 'daemon-reload'], {
        encoding: 'utf8',
        timeout: 10_000,
      });
      const en = spawnSync(
        'systemctl',
        ['--user', 'enable', '--now', 'kmind-daemon.service'],
        { encoding: 'utf8', timeout: 10_000 },
      );
      if (en.status === 0) {
        enabled = true;
      } else {
        enableError = (en.stderr || en.stdout || 'systemctl enable failed').trim();
      }
    } catch (err) {
      enableError = err instanceof Error ? err.message : String(err);
    }
    success(
      {
        installed: true,
        platform,
        unitPath,
        logFile,
        enabled,
        enableError,
        manual: enabled
          ? ['kmind daemon status']
          : [
              'systemctl --user daemon-reload',
              'systemctl --user enable --now kmind-daemon.service',
              'kmind daemon status',
            ],
      },
      ctx.json,
    );
    if (!ctx.json) {
      process.stdout.write(
        `Wrote ${unitPath}\n` +
          (enabled
            ? 'systemctl enable --now succeeded. Check: kmind daemon status\n'
            : `Auto-enable failed${enableError ? `: ${enableError}` : ''}\n` +
              `systemctl --user daemon-reload\n` +
              `systemctl --user enable --now kmind-daemon.service\n`),
      );
    }
    return;
  }

  success(
    {
      installed: false,
      platform,
      message:
        'Automatic install not supported on this OS. Run `kmind daemon start` manually or use Task Scheduler.',
      manual: ['kmind daemon start'],
    },
    ctx.json,
  );
}

/**
 * Remove OS service definitions written by `daemon install`.
 */
export async function cmdDaemonUninstall(ctx: AppContext): Promise<void> {
  const platform = process.platform;
  if (platform === 'darwin') {
    const plistPath = path.join(
      osHome(),
      'Library',
      'LaunchAgents',
      'com.kmind.daemon.plist',
    );
    try {
      await fs.unlink(plistPath);
      success(
        {
          removed: true,
          plistPath,
          manual: [`launchctl unload -w ${plistPath}`],
        },
        ctx.json,
      );
    } catch {
      success({ removed: false, plistPath }, ctx.json);
    }
    return;
  }
  if (platform === 'linux') {
    const unitPath = path.join(
      osHome(),
      '.config',
      'systemd',
      'user',
      'kmind-daemon.service',
    );
    try {
      await fs.unlink(unitPath);
      success(
        {
          removed: true,
          unitPath,
          manual: [
            'systemctl --user disable --now kmind-daemon.service',
            'systemctl --user daemon-reload',
          ],
        },
        ctx.json,
      );
    } catch {
      success({ removed: false, unitPath }, ctx.json);
    }
    return;
  }
  success({ removed: false, platform }, ctx.json);
}

async function startDaemonDetached(ctx: AppContext): Promise<void> {
  const pidFile = daemonPidPath();
  const logFile = daemonLogPath();
  await fs.mkdir(path.dirname(logFile), { recursive: true });

  const existingPid = await readPidFile(pidFile);
  if (existingPid !== null && isPidAlive(existingPid)) {
    success(
      {
        started: false,
        running: true,
        pid: existingPid,
        pidFile,
        logFile,
      },
      ctx.json,
    );
    return;
  }

  const cli = resolveCliEntry();
  const logFd = await fs.open(logFile, 'a');
  const child = spawn(process.execPath, [cli, 'daemon', 'start'], {
    detached: true,
    stdio: ['ignore', logFd.fd, logFd.fd],
    env: process.env,
  });
  await logFd.close();

  if (child.pid == null) {
    throw new KMindError('Failed to spawn kmind daemon', {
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
    throw new KMindError('KMind daemon exited immediately', {
      category: 'CONFIG_ERROR',
      severity: 'high',
      retryable: true,
      suggestion: tail || `Inspect ${logFile}`,
    });
  }

  if (ctx.json) {
    success({ started: true, pid: child.pid, pidFile, logFile }, true);
  } else {
    process.stdout.write(`${child.pid}\n`);
  }
}

async function runDaemonForegroundLoop(json: boolean): Promise<void> {
  const pidFile = daemonPidPath();
  const existingPid = await readPidFile(pidFile);
  if (
    existingPid !== null &&
    existingPid !== process.pid &&
    isPidAlive(existingPid)
  ) {
    throw new KMindError('KMind daemon already running', {
      category: 'CONFIG_ERROR',
      severity: 'medium',
      retryable: false,
      suggestion: 'Run `kmind daemon stop` or `kmind daemon status`',
    });
  }
  await fs.mkdir(path.dirname(pidFile), { recursive: true });
  await fs.writeFile(pidFile, `${process.pid}\n`, 'utf8');

  let stopped = false;
  let busy = false;
  let tickSeconds = 30;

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
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  log.info('daemon started', { pid: process.pid, pidFile });
  if (!json) {
    process.stdout.write(
      `kmind daemon running (pid ${process.pid}). Ctrl+C to stop.\n` +
        `Registry: ${scheduleRegistryPath()}\n`,
    );
  }

  const tick = async () => {
    if (stopped || busy) return;
    busy = true;
    try {
      const registry = await loadScheduleRegistry();
      if (registry.entries.length === 0) {
        log.debug('no schedule registry entries');
        return;
      }
      tickSeconds = 30;
      for (const entry of registry.entries) {
        const vaultRoot = path.resolve(entry.vault);
        let vaultCtx;
        try {
          vaultCtx = await resolveContext({
            vault: vaultRoot,
            json: true,
            allowMissing: false,
          });
        } catch (err) {
          log.error('vault open failed', {
            vault: vaultRoot,
            error: err instanceof Error ? err.message : String(err),
          });
          continue;
        }
        try {
          const cfg = await vaultCtx.vault.getConfig();
          tickSeconds = Math.min(tickSeconds, cfg.schedule.tickSeconds || 30);
          await runVaultScheduleTick(vaultCtx, entry.jobs);
        } finally {
          vaultCtx.store.close();
        }
      }
    } catch (err) {
      log.error('daemon tick failed', {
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

function osHome(): string {
  return process.env.HOME?.trim() || process.cwd();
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