import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { PlatformDescriptor } from '@kmind/shared';
import { detectPlatform } from './detect.js';
import { loadPluginLedger } from './ledger.js';
import {
  cordisPatchHasEntry,
  parseConfig,
  resolveInstallTargets,
  tomlHasSection,
} from './merge-config.js';
import { expandUserPath, type HomedirOptions } from './paths.js';
import { getPlatformDescriptor, loadPlatformRegistry } from './registry.js';

export type DoctorCode =
  | 'ok'
  | 'platform_not_found'
  | 'platform_drift'
  | 'mcp_unreachable'
  | 'sessions_unreadable'
  | 'not_installed'
  | 'config_missing_key';

export interface DoctorCheck {
  code: DoctorCode;
  ok: boolean;
  message: string;
}

export interface DoctorReport {
  id: string;
  label: string;
  installed: boolean;
  detected: boolean;
  checks: DoctorCheck[];
  ok: boolean;
}

export interface DoctorOptions extends HomedirOptions {
  /** Probe MCP HTTP /health (default 127.0.0.1:7822). */
  probeHttp?: boolean;
  httpHost?: string;
  httpPort?: number;
  /** Skip platform verify.command subprocesses (UI/polling paths). */
  skipVerifyCommand?: boolean;
  /** Repo root for project-level MCP config checks. */
  repoRoot?: string;
}

/**
 * Run health checks for one platform (or summarize all when id omitted via listDoctor).
 */
export async function doctorPlatform(
  id: string,
  options: DoctorOptions = {},
): Promise<DoctorReport> {
  const descriptor = await getPlatformDescriptor(id, options);
  return doctorDescriptor(descriptor, options);
}

/**
 * Doctor every known platform descriptor.
 */
export async function doctorAllPlatforms(
  options: DoctorOptions = {},
): Promise<DoctorReport[]> {
  const all = await loadPlatformRegistry(options);
  const reports: DoctorReport[] = [];
  for (const d of all) {
    reports.push(await doctorDescriptor(d, options));
  }
  return reports;
}

async function doctorDescriptor(
  descriptor: PlatformDescriptor,
  options: DoctorOptions,
): Promise<DoctorReport> {
  const checks: DoctorCheck[] = [];
  const ledger = await loadPluginLedger(options);
  const installed = Boolean(ledger.installed[descriptor.id]);
  if (!installed) {
    checks.push({
      code: 'not_installed',
      ok: false,
      message: 'Not present in ~/.kmind/plugins.json',
    });
  }

  const detected = await detectPlatform(descriptor, {
    ...options,
    skipVerifyCommand: options.skipVerifyCommand,
  });
  if (!detected.detected) {
    checks.push({
      code: 'platform_not_found',
      ok: false,
      message: detected.reason ?? 'Platform not detected',
    });
  }

  if (descriptor.install.kind === 'cordis-patch') {
    const mcpPath = expandUserPath(descriptor.install.mcpConfigPath!, options);
    const entryId = descriptor.install.entryId ?? 'mcp-kmind';
    const hasEntry = await cordisPatchHasEntry(mcpPath, entryId);
    if (installed && !hasEntry) {
      checks.push({
        code: 'config_missing_key',
        ok: false,
        message: `Cordis patch entry ${entryId} missing in ${mcpPath}`,
      });
    } else if (hasEntry) {
      checks.push({
        code: 'ok',
        ok: true,
        message: `Cordis patch entry ${entryId} present`,
      });
    }
  } else if (descriptor.install.kind === 'config-inject') {
    const targets = resolveInstallTargets(descriptor, options);
    if (targets.length === 0 && installed) {
      checks.push({
        code: 'platform_drift',
        ok: false,
        message:
          'Project-level descriptor with no repoRoot — run doctor from inside the repo or pass --project-path',
      });
    }
    for (const mcpPath of targets) {
      try {
        const raw = await fs.readFile(mcpPath, 'utf8');
        let hasKmind = false;
        if (descriptor.install.format === 'toml') {
          hasKmind = tomlHasSection(
            raw,
            [...(descriptor.install.mcpKeyPath ?? []), 'kmind'].join('.'),
          );
        } else {
          const parsed = parseConfig(raw, descriptor.install.format);
          let cur: unknown = parsed;
          for (const key of descriptor.install.mcpKeyPath ?? []) {
            if (!cur || typeof cur !== 'object' || Array.isArray(cur)) {
              cur = undefined;
              break;
            }
            cur = (cur as Record<string, unknown>)[key];
          }
          hasKmind =
            Boolean(cur) &&
            typeof cur === 'object' &&
            !Array.isArray(cur) &&
            'kmind' in (cur as Record<string, unknown>);
        }
        if (installed && !hasKmind) {
          checks.push({
            code: 'config_missing_key',
            ok: false,
            message: `MCP key kmind missing in ${mcpPath}`,
          });
        } else if (hasKmind) {
          checks.push({
            code: 'ok',
            ok: true,
            message: `MCP kmind entry present in ${mcpPath}`,
          });
        }
      } catch {
        if (installed) {
          checks.push({
            code: 'platform_drift',
            ok: false,
            message: `MCP config unreadable or missing: ${mcpPath}`,
          });
        }
      }
    }
  } else if (installed) {
    // gateway / sidecar-only forms never own a local MCP config file; the
    // ledger entry alone is the install record.
    checks.push({
      code: 'ok',
      ok: true,
      message: `Ledger entry present (${descriptor.install.kind}: no platform config required)`,
    });
  }

  if (descriptor.skills) {
    const skillsDir = expandUserPath(descriptor.skills.dir, options);
    try {
      await fs.access(skillsDir);
      checks.push({
        code: 'ok',
        ok: true,
        message: `Skills dir readable: ${skillsDir}`,
      });
    } catch {
      if (installed) {
        checks.push({
          code: 'platform_drift',
          ok: false,
          message: `Skills dir missing: ${skillsDir}`,
        });
      }
    }
  }

  for (const session of descriptor.sessions) {
    const trimmed = session.glob
      .replace(/\/\*\*.*$/, '')
      .replace(/\*.*$/, '');
    const root = expandUserPath(trimmed, options);
    try {
      await fs.access(path.dirname(root));
      checks.push({
        code: 'ok',
        ok: true,
        message: `Sessions parent readable: ${path.dirname(root)}`,
      });
    } catch {
      try {
        await fs.access(root);
        checks.push({
          code: 'ok',
          ok: true,
          message: `Sessions path readable: ${root}`,
        });
      } catch {
        checks.push({
          code: 'sessions_unreadable',
          ok: false,
          message: `Sessions path unreadable: ${root}`,
        });
      }
    }
  }

  if (options.probeHttp) {
    const host = options.httpHost ?? '127.0.0.1';
    const port = options.httpPort ?? 7822;
    const ok = await probeHealth(host, port);
    checks.push({
      code: ok ? 'ok' : 'mcp_unreachable',
      ok,
      message: ok
        ? `MCP /health ok at http://${host}:${port}/health`
        : `MCP /health unreachable at http://${host}:${port}/health`,
    });
  }

  return {
    id: descriptor.id,
    label: descriptor.label,
    installed,
    detected: detected.detected,
    checks,
    ok: checks.filter((c) => !c.ok).length === 0,
  };
}

async function probeHealth(host: string, port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://${host}:${port}/health`, {
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) return false;
    const body = (await res.json()) as { ok?: boolean };
    return body.ok === true;
  } catch {
    return false;
  }
}
