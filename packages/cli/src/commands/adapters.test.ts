import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import path from 'node:path';
import type { AppContext } from '../context.js';
import { cmdAdaptersInstall, cmdAdaptersList, withResolvedMcpLaunch } from './adapters.js';

describe('withResolvedMcpLaunch', () => {
  it('given mcpServers kmind placeholder when resolve then uses node absolute path', () => {
    const cli = path.join('/abs', 'KMind', 'packages', 'cli', 'dist', 'index.js');
    const out = withResolvedMcpLaunch(
      {
        mcpServers: {
          kmind: { command: 'kmind', args: ['mcp-serve'] },
          other: { command: 'echo' },
        },
      },
      cli,
    );
    expect(out).toEqual({
      mcpServers: {
        kmind: { command: 'node', args: [cli, 'mcp-serve'] },
        other: { command: 'echo' },
      },
    });
  });

  it('given mcp_servers (codex) when resolve then rewrites kmind entry', () => {
    const cli = '/tmp/kmind/packages/cli/dist/index.js';
    const out = withResolvedMcpLaunch(
      { mcp_servers: { kmind: { command: 'kmind', args: ['mcp-serve'] } } },
      cli,
    );
    expect(out.mcp_servers).toEqual({
      kmind: { command: 'node', args: [cli, 'mcp-serve'] },
    });
  });
});

describe('adapters compatibility view (descriptor-backed)', () => {
  let log: string[];

  function fakeCtx(): AppContext {
    return { json: false } as AppContext;
  }

  beforeEach(() => {
    log = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      log.push(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('given list when called then deprecation line first + descriptor rows', async () => {
    await cmdAdaptersList(fakeCtx());
    expect(log[0]).toContain(
      'adapters 已并入平台描述符，请改用 kmind plugin list / kmind setup agent',
    );
    const rows = JSON.parse(log.slice(1).join('')) as Array<{
      name: string;
      version: string;
      detected: boolean;
    }>;
    const cursor = rows.find((r) => r.name === 'cursor');
    expect(cursor).toBeDefined();
    expect(typeof cursor!.version).toBe('string');
    expect(typeof cursor!.detected).toBe('boolean');
  });

  it('given install when called then fails pointing to setup agent', async () => {
    const errLog: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      errLog.push(String(chunk));
      return true;
    });
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('process.exit called');
    }) as never);
    try {
      await expect(cmdAdaptersInstall(fakeCtx(), 'cursor')).rejects.toThrow(
        'process.exit called',
      );
    } finally {
      exitSpy.mockRestore();
    }
    expect(errLog.join('')).toContain('kmind setup agent');
  });
});
