import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createVault } from '@kmind/core';
import type { AppContext } from '../context.js';
import { cmdIngest } from './ingest.js';

describe('cmdIngest', () => {
  let home: string;
  let log: string[];

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-ingest-cli-'));
    log = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      log.push(String(chunk));
      return true;
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(home, { recursive: true, force: true });
  });

  async function fakeCtx(): Promise<AppContext> {
    const vault = createVault(path.join(home, '.kmind'));
    await vault.init();
    return {
      json: true,
      vault,
      store: { close: () => undefined },
    } as unknown as AppContext;
  }

  it('given dry-run when called then reports without writing', async () => {
    const dir = path.join(home, 'fake', 'sessions');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, 's1.jsonl'),
      [
        JSON.stringify({ role: 'user', content: 'a', timestamp: '2026-12-14T02:00:00.000Z' }),
        JSON.stringify({ role: 'assistant', content: 'b', timestamp: '2026-12-14T02:00:01.000Z' }),
        JSON.stringify({ role: 'user', content: 'c', timestamp: '2026-12-14T02:00:02.000Z' }),
        JSON.stringify({ role: 'assistant', content: 'd', timestamp: '2026-12-14T02:00:03.000Z' }),
      ].join('\n'),
      'utf8',
    );
    await cmdIngest(await fakeCtx(), {
      dryRun: true,
      policy: 'draft',
      sources: [
        { platform: 'fake', glob: '~/fake/sessions/**/*.jsonl', format: 'plain-jsonl' },
      ],
      homedir: home,
    });
    const payload = JSON.parse(log.join('')) as { dryRun: boolean; ingested: number };
    expect(payload.dryRun).toBe(true);
    expect(payload.ingested).toBe(1);
  });

  it('given policy off when called then no-op report', async () => {
    await cmdIngest(await fakeCtx(), {
      policy: 'off',
      sources: [],
      homedir: home,
    });
    const payload = JSON.parse(log.join('')) as { ran: boolean };
    expect(payload.ran).toBe(false);
  });
});
