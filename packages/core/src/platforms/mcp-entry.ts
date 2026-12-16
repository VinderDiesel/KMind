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
