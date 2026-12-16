import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectPlatform, loadPlatformRegistry } from '@kmind/core';
import { KMindError } from '@kmind/shared';
import type { AppContext } from '../context.js';
import { fail, success } from '../exit.js';

/**
 * Absolute path to this CLI entry (`packages/cli/dist/index.js`).
 */
export function resolveCliEntry(): string {
  return path.resolve(fileURLToPath(new URL('../index.js', import.meta.url)));
}

export interface ResolveMcpLaunchOptions {
  cliEntry?: string;
  /** Absolute vault root; injects `--vault <path>` before `mcp-serve`. */
  vault?: string;
}

/**
 * Rewrite kmind MCP server entries to `node <cli> [--vault <path>] mcp-serve`.
 * Templates may still use `command: "kmind"` as a placeholder.
 */
export function withResolvedMcpLaunch(
  content: Record<string, unknown>,
  options: ResolveMcpLaunchOptions | string = {},
): Record<string, unknown> {
  const opts: ResolveMcpLaunchOptions =
    typeof options === 'string' ? { cliEntry: options } : options;
  const cliEntry = opts.cliEntry ?? resolveCliEntry();
  const args =
    opts.vault && opts.vault.length > 0
      ? [cliEntry, '--vault', path.resolve(opts.vault), 'mcp-serve']
      : [cliEntry, 'mcp-serve'];
  const launch = { command: 'node', args };
  const out = structuredClone(content) as Record<string, unknown>;
  for (const key of ['mcpServers', 'mcp_servers'] as const) {
    const servers = out[key];
    if (!servers || typeof servers !== 'object' || Array.isArray(servers)) continue;
    const map = servers as Record<string, unknown>;
    if (!('kmind' in map)) continue;
    const prev =
      map.kmind && typeof map.kmind === 'object' && !Array.isArray(map.kmind)
        ? (map.kmind as Record<string, unknown>)
        : {};
    map.kmind = { ...prev, ...launch };
  }
  return out;
}

/**
 * Deprecated compatibility view: list platform descriptors in the old
 * adapter row shape (`{ name, version, detected }`). Prints a deprecation
 * notice first; `kmind plugin list` is the supported command now.
 * Detection skips the verify subprocess (path-presence checks only) so the
 * view stays fast.
 */
export async function cmdAdaptersList(ctx: AppContext): Promise<void> {
  process.stdout.write(
    'adapters 已并入平台描述符，请改用 kmind plugin list / kmind setup agent\n',
  );
  const descriptors = await loadPlatformRegistry();
  const rows = [];
  for (const d of descriptors) {
    const detected = await detectPlatform(d, { skipVerifyCommand: true });
    rows.push({
      name: d.id,
      version: d.versionRange ?? 'descriptor',
      detected: detected.detected,
    });
  }
  success(rows, ctx.json);
}

export interface AdaptersInstallOptions {
  skipSkills?: boolean;
  /**
   * Pin MCP to repo `.kmind-knowledge/` and write project-local config when possible
   * (Cursor: `<repo>/.cursor/mcp.json`).
   */
  project?: boolean;
  cwd?: string;
}

/**
 * Retired: adapters merged into platform descriptors. Always fails with a
 * pointer to `kmind setup agent <id>` (descriptor-driven MCP + skills install).
 */
export async function cmdAdaptersInstall(
  ctx: AppContext,
  name: string,
  _options: AdaptersInstallOptions = {},
): Promise<void> {
  fail(
    new KMindError(`adapters install is retired (${name})`, {
      category: 'ADAPTER_ERROR',
      severity: 'medium',
      retryable: false,
      suggestion:
        'adapters 已并入平台描述符，请改用 `kmind setup agent <id>`（如 `kmind setup agent cursor`）；平台清单见 `kmind plugin list`',
    }),
    ctx.json,
  );
}
