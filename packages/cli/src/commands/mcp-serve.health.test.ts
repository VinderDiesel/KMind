import { describe, expect, it, afterEach, vi } from 'vitest';
import {
  probeMcpHttpHealth,
  waitForMcpHttpHealth,
} from './mcp-serve.js';

describe('probeMcpHttpHealth', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('given healthy response when probe then true', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ ok: true, name: 'kmind' }),
      })),
    );
    await expect(probeMcpHttpHealth('127.0.0.1', 7822)).resolves.toBe(true);
  });

  it('given non-ok body when probe then false', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ ok: false }),
      })),
    );
    await expect(probeMcpHttpHealth('127.0.0.1', 7822)).resolves.toBe(false);
  });

  it('given fetch error when probe then false', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('ECONNREFUSED');
      }),
    );
    await expect(probeMcpHttpHealth('127.0.0.1', 7822)).resolves.toBe(false);
  });
});

describe('waitForMcpHttpHealth', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('given eventual success when wait then true', async () => {
    let n = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        n += 1;
        if (n < 3) throw new Error('not yet');
        return { ok: true, json: async () => ({ ok: true }) };
      }),
    );
    await expect(
      waitForMcpHttpHealth('127.0.0.1', 7822, {
        attempts: 5,
        intervalMs: 1,
      }),
    ).resolves.toBe(true);
    expect(n).toBeGreaterThanOrEqual(3);
  });

  it('given never ready when wait then false', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('down');
      }),
    );
    await expect(
      waitForMcpHttpHealth('127.0.0.1', 7822, {
        attempts: 3,
        intervalMs: 1,
      }),
    ).resolves.toBe(false);
  });
});
