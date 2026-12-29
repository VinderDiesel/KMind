import type { McpServerEntry } from './merge-config.js';

export interface BuildKmindMcpEntryOptions {
  /** Absolute path to CLI entry (packages/cli/dist/index.js). */
  cliEntry: string;
  /** When true, write HTTP URL instead of stdio launch. */
  http?: boolean;
  /** Optional vault pin for stdio launch. */
  vault?: string;
  httpHost?: string;
  httpPort?: number;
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
