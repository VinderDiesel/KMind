import path from 'node:path';
import type { McpServerEntry } from './merge-config.js';

/** How a stdio KMind MCP entry should be launched. */
export type McpLaunchMode = 'local' | 'portable';

export interface BuildKmindMcpEntryOptions {
  /** Absolute path to CLI entry (packages/cli/dist/index.js). */
  cliEntry: string;
  /** When true, write HTTP URL instead of stdio launch. */
  http?: boolean;
  /** Optional vault pin for stdio launch. */
  vault?: string;
  httpHost?: string;
  httpPort?: number;
  /**
   * `local` writes `node <cliEntry>` for machine-local installs.
   * `portable` writes PATH `kmind` so project MCP can be committed.
   */
  launch?: McpLaunchMode;
}

/**
 * Build the kmind MCP server object for a platform config.
 */
export function buildKmindMcpEntry(
  options: BuildKmindMcpEntryOptions,
): McpServerEntry {
  if (options.http) {
    const host = options.httpHost ?? '127.0.0.1';
    const port = options.httpPort ?? 7822;
    return { url: `http://${host}:${port}/mcp` };
  }
  const launch = options.launch ?? 'local';
  if (launch === 'portable') {
    const args =
      options.vault && options.vault.length > 0
        ? ['--vault', options.vault, 'mcp-serve']
        : ['mcp-serve'];
    return { command: 'kmind', args };
  }
  const args =
    options.vault && options.vault.length > 0
      ? [options.cliEntry, '--vault', options.vault, 'mcp-serve']
      : [options.cliEntry, 'mcp-serve'];
  return { command: 'node', args };
}

/**
 * True when `entry` is a stdio kmind launch for this CLI, with or without `--vault`.
 * Used to heal a project-level unpinned entry that kmind wrote earlier.
 */
export function isKmindStdioEntryForCli(
  entry: unknown,
  cliEntry: string,
): boolean {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
  const record = entry as { command?: unknown; args?: unknown };
  if (record.command !== 'node' || !Array.isArray(record.args)) return false;
  const args = record.args.filter(
    (item): item is string => typeof item === 'string',
  );
  return args.includes(cliEntry) && args.includes('mcp-serve');
}

/**
 * True when `entry` looks like a KMind project stdio launch (`kmind` or `node` + `mcp-serve`).
 */
export function isKmindProjectLaunch(entry: unknown): boolean {
  const parsed = parseStdioEntry(entry);
  if (!parsed) return false;
  if (parsed.command !== 'kmind' && parsed.command !== 'node') return false;
  return parsed.args.includes('mcp-serve');
}

/**
 * True when a KMind project launch still points at a machine-local CLI path.
 */
export function isMachineLocalKmindEntry(entry: unknown): boolean {
  if (!isKmindProjectLaunch(entry)) return false;
  const parsed = parseStdioEntry(entry);
  if (!parsed) return false;
  if (parsed.command === 'node') return true;
  return parsed.args.some((arg) => path.isAbsolute(arg));
}

function parseStdioEntry(
  entry: unknown,
): { command: string; args: string[] } | null {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const record = entry as { command?: unknown; args?: unknown };
  if (typeof record.command !== 'string' || !Array.isArray(record.args)) {
    return null;
  }
  const args = record.args.filter(
    (item): item is string => typeof item === 'string',
  );
  return { command: record.command, args };
}
