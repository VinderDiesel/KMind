import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createKnowledgeAsset, resetFactoryCounters } from '@kmind/shared';
import { SqliteStore } from '../storage/sqlite-store.js';
import type { Embedder } from '../embedding/types.js';
import { NgramHashEmbedder } from '../embedding/ngram-embedder.js';
import { indexAssetVectors } from '../embedding/index-vectors.js';
import { retrieve } from './retrieve.js';
import { rrfFuse } from './hybrid.js';

describe('rrfFuse', () => {
  it('given a hit ranked first by every channel when fusing then it scores 1', () => {
    resetFactoryCounters();
    const a = createKnowledgeAsset({ id: 'k-2026-12-03-001' });
    const b = createKnowledgeAsset({ id: 'k-2026-12-03-002' });
    const fused = rrfFuse([
      { channel: 'fulltext', weight: 1, hits: [{ asset: a, score: 9, matchedBy: ['fulltext'] }, { asset: b, score: 1, matchedBy: ['fulltext'] }] },
      { channel: 'semantic', weight: 0.5, hits: [{ asset: a, score: 0.1, matchedBy: ['semantic'] }] },
    ]);
    expect(fused[0]!.asset.id).toBe(a.id);
    expect(fused[0]!.score).toBeCloseTo(1);
    expect(fused[0]!.matchedBy).toEqual(['fulltext', 'semantic']);
    expect(fused[1]!.score).toBeLessThan(fused[0]!.score);
  });

  it('given only empty lists when fusing then nothing is returned', () => {
    expect(rrfFuse([{ channel: 'fulltext', weight: 1, hits: [] }])).toEqual([]);
  });
});

describe('retrieve', () => {
  let dir: string;
  let store: SqliteStore;

  beforeEach(async () => {
    resetFactoryCounters();
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-retrieve-'));
    store = new SqliteStore(path.join(dir, 'index.db'));
    await store.migrate();
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('given a seed linked to cards in two projects when filtering by project then graph expansion keeps only the matching project', async () => {
    await store.upsertAsset(
      createKnowledgeAsset({ id: 'k-2026-12-03-002', project: 'alpha', title: '部署脚本', body: '无关文本' }),
    );
    await store.upsertAsset(
      createKnowledgeAsset({ id: 'k-2026-12-03-003', project: 'beta', title: '其他项目', body: '无关文本' }),
    );
    await store.upsertAsset(
      createKnowledgeAsset({
        id: 'k-2026-12-03-001',
        project: 'alpha',
        title: '索引重建漏文件',
        body: 'reindex 漏文件',
        related: ['k-2026-12-03-002', 'k-2026-12-03-003'],
      }),
    );
    const { hits } = await retrieve(store, {
      query: '索引重建',
      project: 'alpha',
      embedder: null,
      filterStale: false,
    });
    expect(hits.map((h) => h.asset.id)).toEqual(['k-2026-12-03-001', 'k-2026-12-03-002']);
    expect(hits[1]!.matchedBy).toEqual(['graph']);
  });

  it('given excludeIds when retrieving then excluded cards never surface', async () => {
    await store.upsertAsset(createKnowledgeAsset({ id: 'k-2026-12-03-001', title: '并发请求优化', body: 'Promise.all' }));
    await store.upsertAsset(createKnowledgeAsset({ id: 'k-2026-12-03-002', title: '并发请求踩坑', body: '限流' }));
    const { hits } = await retrieve(store, {
      query: '并发请求',
      embedder: null,
      excludeIds: ['k-2026-12-03-001'],
    });
    expect(hits.map((h) => h.asset.id)).toEqual(['k-2026-12-03-002']);
  });

  it('given a failing embedder when retrieving then lexical results return with a semantic_unavailable hint', async () => {
    await store.upsertAsset(createKnowledgeAsset({ id: 'k-2026-12-03-001', title: '并发请求优化', body: 'Promise.all' }));
    const broken: Embedder = {
      id: 'broken:1',
      dimension: 4,
      minSimilarity: 0,
      local: false,
      embed: async () => {
        throw new Error('down');
      },
      embedBatch: async () => {
        throw new Error('down');
      },
    };
    const { hits, hints } = await retrieve(store, { query: '并发请求', embedder: broken });
    expect(hits).toHaveLength(1);
    expect(hints).toContain('semantic_unavailable:broken:1');
  });

  it('given paraphrased text only reachable by vectors when retrieving then the semantic channel recalls it', async () => {
    const embedder = new NgramHashEmbedder(256, 0.05);
    const a = createKnowledgeAsset({
      id: 'k-2026-12-03-001',
      title: 'Promise.all 并行化',
      body: '多个 HTTP 调用改为并行执行，延迟下降一半。',
    });
    await store.upsertAsset(a);
    await indexAssetVectors(store, embedder, [a]);
    const { hits, channels } = await retrieve(store, { query: '并行执行 HTTP 调用', embedder });
    expect(hits[0]?.asset.id).toBe(a.id);
    expect(channels.semantic).toBe(1);
  });
});
