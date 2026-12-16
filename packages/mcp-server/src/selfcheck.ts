import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

export interface SelfCheckOptions {
  /** Absolute path to the kmind CLI entry (dist/index.js). */
  cliEntry: string;
  /** Optional vault pin passed to `mcp-serve`. */
  vault?: string;
  /** Overall timeout (default 15s). */
  timeoutMs?: number;
}

export interface SelfCheckResult {
  ok: boolean;
  /** Tool names reported by the spawned server (empty on failure). */
  tools: string[];
  /** Whether `kmind_status` was listed and callable. */
  statusCallable: boolean;
  error?: string;
}

/**
 * Round-trip proof that an agent-side MCP connection would work:
 * spawn `kmind mcp-serve` over stdio, initialize, list tools, call
 * `kmind_status` once, then close. Never throws; failures are returned.
 */
export async function selfCheck(
  options: SelfCheckOptions,
): Promise<SelfCheckResult> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  let client: Client | undefined;
  let transport: StdioClientTransport | undefined;

  const run = async (): Promise<SelfCheckResult> => {
    const args =
      options.vault && options.vault.length > 0
        ? [options.cliEntry, '--vault', options.vault, 'mcp-serve']
        : [options.cliEntry, 'mcp-serve'];
    transport = new StdioClientTransport({
      command: process.execPath,
      args,
      stderr: 'pipe',
    });
    client = new Client(
      { name: 'kmind-doctor', version: '1.0.0' },
      { capabilities: {} },
    );
    await client.connect(transport);
    const listed = await client.listTools();
    const tools = listed.tools.map((t) => t.name);
    const hasStatus = tools.includes('kmind_status');
    let statusCallable = false;
    if (hasStatus) {
      const result = await client.callTool({
        name: 'kmind_status',
        arguments: {},
      });
      statusCallable = !((result as { isError?: boolean }).isError ?? false);
    }
    return {
      ok: hasStatus && statusCallable,
      tools,
      statusCallable,
      error: hasStatus
        ? statusCallable
          ? undefined
          : 'kmind_status call returned an error'
        : 'kmind_status missing from tools/list',
    };
  };

  try {
    return await Promise.race([
      run(),
      new Promise<SelfCheckResult>((resolve) =>
        setTimeout(
          () =>
            resolve({
              ok: false,
              tools: [],
              statusCallable: false,
              error: `round-trip timed out after ${timeoutMs}ms`,
            }),
          timeoutMs,
        ),
      ),
    ]);
  } catch (err) {
    return {
      ok: false,
      tools: [],
      statusCallable: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    try {
      await client?.close();
    } catch {
      /* best-effort */
    }
    try {
      await transport?.close();
    } catch {
      /* best-effort */
    }
  }
}
