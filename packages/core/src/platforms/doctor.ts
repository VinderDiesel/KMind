import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { PlatformDescriptor } from '@kmind/shared';
import { PROJECT_VAULT_DIRNAME } from '../storage/resolve-vault.js';
import { detectPlatform } from './detect.js';
import { loadPluginLedger } from './ledger.js';
import {
  cordisPatchHasEntry,
  parseConfig,
  resolveInstallTargets,
  tomlHasSection,
  tomlSectionText,
} from './merge-config.js';
import { expandUserPath, type HomedirOptions } from './paths.js';
import { getPlatformDescriptor, loadPlatformRegistry } from './registry.js';
import { cursorVaultHookInstalled } from './cursor-hooks.js';
import { isMachineLocalKmindEntry } from './mcp-entry.js';
import {
  DSH_VAULT_PLUGIN_NAME,
  dshPatchPath,
  dshVaultPluginInstalled,
  hermesVaultPluginInstalled,
  qoderVaultHookInstalled,
} from './session-vault.js';
import YAML from 'yaml';

export type DoctorCode =
  | 'ok'
  | 'platform_not_found'
  | 'platform_drift'
  | 'mcp_unreachable'
  | 'sessions_unreadable'
  | 'not_installed'
  | 'config_missing_key'
  | 'global_vault_mispin'
  | 'mcp_entry_machine_local'
  | 'cursor_vault_hook_missing'
  | 'session_vault_locator_missing';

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
      const pinned = await cordisPinnedVault(mcpPath, entryId);
      if (pinned && isProjectVaultPath(pinned)) {
        checks.push({
          code: 'global_vault_mispin',
          ok: false,
          message:
            `Global Cordis MCP config ${mcpPath} pins project vault ` +
            `--vault ${pinned}; rerun \`kmind plugin install ${descriptor.id}\` ` +
            '(global entries must not pin a project vault)',
        });
      }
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
    for (const target of targets) {
      const mcpPath = target.path;
      try {
        const raw = await fs.readFile(mcpPath, 'utf8');
        let hasKmind = false;
        let kmindEntry: unknown;
        if (descriptor.install.format === 'toml') {
          const sectionName = [
            ...(descriptor.install.mcpKeyPath ?? []),
            'kmind',
          ].join('.');
          hasKmind = tomlHasSection(raw, sectionName);
          if (hasKmind) {
            const pinned = pinnedVaultFromTomlSection(
              tomlSectionText(raw, sectionName) ?? '',
            );
            if (target.scope === 'global' && pinned && isProjectVaultPath(pinned)) {
              checks.push({
                code: 'global_vault_mispin',
                ok: false,
                message:
                  `Global MCP config ${mcpPath} pins project vault ` +
                  `--vault ${pinned}; rerun \`kmind plugin install ${descriptor.id}\` ` +
                  '(global entries must not pin a project vault)',
              });
            }
          }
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
          if (hasKmind) kmindEntry = (cur as Record<string, unknown>).kmind;
          const pinned = pinnedVaultFromEntry(kmindEntry);
          if (target.scope === 'global' && pinned && isProjectVaultPath(pinned)) {
            checks.push({
              code: 'global_vault_mispin',
              ok: false,
              message:
                `Global MCP config ${mcpPath} pins project vault ` +
                `--vault ${pinned}; rerun \`kmind plugin install ${descriptor.id}\` ` +
                '(global entries must not pin a project vault)',
            });
          }
          if (target.scope === 'project' && isMachineLocalKmindEntry(kmindEntry)) {
            checks.push({
              code: 'mcp_entry_machine_local',
              ok: false,
              message:
                `Project MCP ${mcpPath} launches a machine-local path; run \`kmind setup agent ${descriptor.id} --project-path .\` to rewrite a portable entry`,
            });
          }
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

  if (descriptor.id === 'cursor' && installed) {
    const hooked = await cursorVaultHookInstalled(options);
    if (hooked) {
      checks.push({
        code: 'ok',
        ok: true,
        message: 'Cursor vault-path hook present',
      });
    } else {
      checks.push({
        code: 'cursor_vault_hook_missing',
        ok: false,
        message:
          'Cursor vault-path hook missing — run `kmind setup agent cursor` so the global MCP can locate the session project vault',
      });
    }
  }

  if ((descriptor.id === 'qoder' || descriptor.id === 'qoder-cn') && installed) {
    const hooked = await qoderVaultHookInstalled(descriptor.id, options);
    checks.push(
      hooked
        ? { code: 'ok', ok: true, message: 'Qoder vault-path hook present' }
        : {
            code: 'session_vault_locator_missing',
            ok: false,
            message: `${descriptor.label} vault-path hook missing — run \`kmind setup agent ${descriptor.id}\` so the global MCP can locate the session project vault`,
          },
    );
  }

  if (descriptor.id === 'hermes' && installed) {
    const hooked = await hermesVaultPluginInstalled(options);
    checks.push(
      hooked
        ? { code: 'ok', ok: true, message: 'Hermes vault-path plugin present' }
        : {
            code: 'session_vault_locator_missing',
            ok: false,
            message:
              'Hermes vault-path plugin missing — run `kmind setup agent hermes` so the global MCP can locate the session project vault',
          },
    );
  }

  if (descriptor.id === 'deepseek-harness' && installed) {
    const patchPath = dshPatchPath(options);
    const pluginOk = await dshVaultPluginInstalled(patchPath);
    const entryName = await cordisEntryName(patchPath, descriptor.install.entryId ?? 'mcp-kmind');
    const named = entryName === DSH_VAULT_PLUGIN_NAME;
    checks.push(
      pluginOk && named
        ? { code: 'ok', ok: true, message: 'DeepSeek Harness vault-path plugin present' }
        : {
            code: 'session_vault_locator_missing',
            ok: false,
            message:
              'DeepSeek Harness vault-path plugin missing — run `kmind setup agent deepseek-harness` so the global MCP can locate the session project vault',
          },
    );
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

async function cordisEntryName(
  patchPath: string,
  entryId: string,
): Promise<string | null> {
  try {
    const parsed = YAML.parse(await fs.readFile(patchPath, 'utf8')) as unknown;
    if (!Array.isArray(parsed)) return null;
    const entry = parsed.find(
      (item) =>
        item &&
        typeof item === 'object' &&
        String((item as { id?: unknown }).id ?? '') === entryId,
    ) as { name?: unknown } | undefined;
    return entry?.name != null ? String(entry.name) : null;
  } catch {
    return null;
  }
}

async function cordisPinnedVault(
  patchPath: string,
  entryId: string,
): Promise<string | null> {
  try {
    const parsed = YAML.parse(await fs.readFile(patchPath, 'utf8')) as unknown;
    if (!Array.isArray(parsed)) return null;
    const entry = parsed.find(
      (item) =>
        item &&
        typeof item === 'object' &&
        String((item as { id?: unknown }).id ?? '') === entryId,
    ) as { config?: { args?: unknown } } | undefined;
    const args = entry?.config?.args;
    if (!Array.isArray(args)) return null;
    const i = args.indexOf('--vault');
    if (i < 0 || i + 1 >= args.length) return null;
    return String(args[i + 1]);
  } catch {
    return null;
  }
}

/** Vault path from a stdio entry's `--vault` arg, or null when unpinned. */
function pinnedVaultFromEntry(entry: unknown): string | null {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const args = (entry as Record<string, unknown>).args;
  if (!Array.isArray(args)) return null;
  const i = args.indexOf('--vault');
  if (i < 0 || i + 1 >= args.length) return null;
  return String(args[i + 1]);
}

/** True when the path points at a repo-local `.kmind-knowledge/` vault. */
function isProjectVaultPath(p: string): boolean {
  return p.split(/[/\\]/).includes(PROJECT_VAULT_DIRNAME);
}

/** Vault path from a rendered TOML `args = [..., "--vault", "<p>", ...]`. */
function pinnedVaultFromTomlSection(sectionText: string): string | null {
  const m = sectionText.match(/"--vault"\s*,\s*"([^"]+)"/);
  return m ? m[1]! : null;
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
