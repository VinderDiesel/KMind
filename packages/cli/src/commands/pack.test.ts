import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createVault, SqliteStore } from '@kmind/core';
import type { KnowledgeAsset } from '@kmind/shared';
import { cmdPack } from './pack.js';
import type { AppContext } from '../context.js';

function stubAsset(): KnowledgeAsset {
  const now = '2026-11-01T12:00:00.000Z';
  return {
    id: 'k-2026-11-01-900',
    title: '预算裁剪示例实现',
    type: 'best_practice',
    project: 'demo',
    status: 'reviewed',
    confidence: 0.9,
    timestamp: now,
    ontologyClass: 'Practice',
    expiresAt: null,
    source: { terminal: 'manual', rawPath: 'manual/x.jsonl', capturedAt: now },
    context: {
      problem: 'budget',
      alternatives: [],
      decision: 'budget',
      rationale: 'cli pack test',
      tradeOffs: [],
    },
    tags: [],
    related: [],
    links: [],
    metadata: {},
    body: `## 实现方式\n${'预算细节内容'.repeat(60)}\n`,
  } as KnowledgeAsset;
}

describe('cmdPack maxChars', () => {
  let dir: string;

  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-pack-cli-'));
    const vault = createVault(dir);
    await vault.init();
    const store = new SqliteStore(vault.indexPath);
    await store.migrate();
    await store.upsertAsset(stubAsset());
    store.close();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function runPack(options: Record<string, unknown>) {
    const spy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true);
    try {
      await cmdPack({ json: true } as unknown as AppContext, {
        vault: dir,
        id: 'k-2026-11-01-900',
        ...options,
      } as Parameters<typeof cmdPack>[1]);
      const out = spy.mock.calls.map((c) => String(c[0])).join('');
      return JSON.parse(out) as {
        budget?: { maxChars: number; truncated: boolean };
        hints: string[];
      };
    } finally {
      spy.mockRestore();
    }
  }

  it('forwards valid --max-chars to budget', async () => {
    const pack = await runPack({ maxChars: '500' });
    expect(pack.budget?.maxChars).toBe(500);
    expect(pack.hints.some((h) => h.includes('invalid max_chars'))).toBe(false);
  });

  it('falls back to detail default on invalid --max-chars with hint', async () => {
    const pack = await runPack({ maxChars: 'abc' });
    expect(pack.budget?.maxChars).toBe(12000);
    expect(
      pack.hints.some((h) => h.includes('invalid max_chars=abc，已回落默认 12000')),
    ).toBe(true);
  });

  it('uses brief default when invalid --max-chars with detail=brief', async () => {
    const pack = await runPack({ maxChars: '-1', detail: 'brief' });
    expect(pack.budget?.maxChars).toBe(4000);
    expect(
      pack.hints.some((h) => h.includes('invalid max_chars=-1，已回落默认 4000')),
    ).toBe(true);
  });
});
