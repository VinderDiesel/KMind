import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createJudge, WeightsSchema } from '@kmind/freshness-judge';
import { createKnowledgeAsset, KMindError, resetFactoryCounters } from '@kmind/shared';
import { createVault } from '../storage/vault.js';
import { SqliteStore } from '../storage/sqlite-store.js';
import { createQueryEngine } from './engine.js';
import { buildContextPack } from './context-pack.js';
import { downrankCurrentPairs } from '../lifecycle/apply-freshness.js';

const sameProjectSupersedes = WeightsSchema.parse({
  version: 1,
  inputDim: 9,
  hiddenDim: 1,
  labels: ['unrelated', 'duplicate', 'supersedes'],
  w1: [0, 0, 0, 0, 0, 10, 0, 0, 0],
  b1: [0],
  w2: [0, 0, 1],
  b2: [0, 0, 0],
});

describe('freshness search and pack', () => {
  let dir: string;
  let store: SqliteStore;
  let vaultRoot: string;

  beforeEach(async () => {
    resetFactoryCounters();
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-fresh-'));
    vaultRoot = path.join(dir, 'vault');
    const vault = createVault(vaultRoot);
    await vault.init();
    store = new SqliteStore(vault.indexPath);
    await store.migrate();
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('given deprecated card when search then it is excluded', async () => {
    const stale = createKnowledgeAsset({
      id: 'k-2026-01-01-001',
      title: 'frontend stack old',
      project: 'demo',
    });
    stale.status = 'deprecated';
    const live = createKnowledgeAsset({
      id: 'k-2026-01-01-002',
      title: 'frontend stack live',
      project: 'demo',
    });
    await store.upsertAsset(stale);
    await store.upsertAsset(live);
    const engine = createQueryEngine(createVault(vaultRoot), store, { judge: null });
    const results = await engine.search({ query: 'frontend stack', project: 'demo' });
    expect(results.map((r) => r.asset.id)).toEqual([live.id]);
  });

  it('given expired card when search then it is excluded', async () => {
    const stale = createKnowledgeAsset({
      id: 'k-2026-01-01-003',
      title: 'frontend stack expired',
      project: 'demo',
    });
    stale.expiresAt = '2020-01-01T00:00:00.000Z';
    await store.upsertAsset(stale);
    const engine = createQueryEngine(createVault(vaultRoot), store, { judge: null });
    const results = await engine.search({
      query: 'frontend stack expired',
      project: 'demo',
    });
    expect(results).toHaveLength(0);
  });

  it('given includeStale when search then deprecated card returns', async () => {
    const stale = createKnowledgeAsset({
      id: 'k-2026-01-01-004',
      title: 'frontend stack kept',
      project: 'demo',
    });
    stale.status = 'deprecated';
    await store.upsertAsset(stale);
    const engine = createQueryEngine(createVault(vaultRoot), store, { judge: null });
    const results = await engine.search({
      query: 'frontend stack kept',
      project: 'demo',
      includeStale: true,
    });
    expect(results.map((r) => r.asset.id)).toContain(stale.id);
  });

  it('given exact id of deprecated card when search then returns it marked stale', async () => {
    const stale = createKnowledgeAsset({
      id: 'k-2026-01-01-005',
      title: 'closed decision',
      project: 'demo',
    });
    stale.status = 'deprecated';
    await store.upsertAsset(stale);
    const engine = createQueryEngine(createVault(vaultRoot), store, { judge: null });
    const results = await engine.search({ query: stale.id, project: 'demo' });
    expect(results).toHaveLength(1);
    expect(results[0]?.stale).toBe(true);
  });

  it('given supersede when asOf before and after then old card visibility changes', async () => {
    const oldA = createKnowledgeAsset({
      id: 'k-2026-01-01-006',
      title: 'legacy choice react',
      project: 'demo',
    });
    oldA.timestamp = '2026-01-01T00:00:00.000Z';
    const neu = createKnowledgeAsset({
      id: 'k-2026-06-01-001',
      title: 'legacy choice vue',
      project: 'demo',
      links: [{ id: oldA.id, relation: 'supersedes' }],
    });
    neu.timestamp = '2026-06-01T00:00:00.000Z';
    await store.upsertAsset(oldA);
    await store.upsertAsset(neu);
    const engine = createQueryEngine(createVault(vaultRoot), store, { judge: null });
    const before = await engine.search({
      query: 'legacy choice',
      project: 'demo',
      asOf: '2026-03-01T00:00:00.000Z',
    });
    const after = await engine.search({
      query: 'legacy choice',
      project: 'demo',
      asOf: '2026-07-01T00:00:00.000Z',
    });
    expect(before.map((r) => r.asset.id)).toContain(oldA.id);
    expect(after.map((r) => r.asset.id)).not.toContain(oldA.id);
    expect(after.map((r) => r.asset.id)).toContain(neu.id);
  });

  it('given malformed asOf when search then throws', async () => {
    const engine = createQueryEngine(createVault(vaultRoot), store, { judge: null });
    await expect(engine.search({ query: 'x', asOf: 'yesterday' })).rejects.toBeInstanceOf(
      KMindError,
    );
  });

  it('given deprecated focus id when pack then card returns with stale hint', async () => {
    const stale = createKnowledgeAsset({
      id: 'k-2026-01-01-007',
      title: 'old pack',
      project: 'demo',
    });
    stale.status = 'deprecated';
    await store.upsertAsset(stale);
    const pack = await buildContextPack(store, { id: stale.id });
    expect(pack.focus?.id).toBe(stale.id);
    expect(pack.hints.some((h) => h.includes('已失效'))).toBe(true);
  });

  it('given fixture judge when downrank then older score drops', () => {
    const older = createKnowledgeAsset({
      id: 'k-2026-01-01-008',
      title: 'frontend stack react',
      project: 'demo',
    });
    older.timestamp = '2026-01-01T00:00:00.000Z';
    const newer = createKnowledgeAsset({
      id: 'k-2026-06-01-002',
      title: 'frontend stack vue',
      project: 'demo',
    });
    newer.timestamp = '2026-06-01T00:00:00.000Z';
    const ranked = downrankCurrentPairs(
      [
        { asset: older, score: 1, matchedBy: ['fulltext'] },
        { asset: newer, score: 0.8, matchedBy: ['fulltext'] },
      ],
      createJudge(sameProjectSupersedes),
      0.75,
    );
    const oldHit = ranked.find((r) => r.asset.id === older.id);
    expect(oldHit?.score).toBeLessThan(0.1);
    expect(ranked[0]?.asset.id).toBe(newer.id);
  });
});
