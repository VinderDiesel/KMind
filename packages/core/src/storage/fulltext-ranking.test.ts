import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createKnowledgeAsset, resetFactoryCounters } from '@kmind/shared';
import { SqliteStore } from './sqlite-store.js';

describe('SqliteStore fulltext ranking', () => {
  let dir: string;
  let store: SqliteStore;

  beforeEach(async () => {
    resetFactoryCounters();
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-fts-'));
    store = new SqliteStore(path.join(dir, 'index.db'));
    await store.migrate();
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('given Chinese body text when querying a two-char word then the card is recalled', async () => {
    await store.upsertAsset(
      createKnowledgeAsset({
        id: 'k-2026-12-02-001',
        title: 'sqlite 维护',
        body: 'reindex 后索引重建漏文件，需要按 content_hash 复用。',
      }),
    );
    const hits = await store.fulltextRanked({ query: '索引', limit: 5 });
    expect(hits.map((h) => h.asset.id)).toEqual(['k-2026-12-02-001']);
  });

  it('given a title hit and a body-only hit when ranking then the title hit ranks first', async () => {
    const older = createKnowledgeAsset({
      id: 'k-2026-12-02-001',
      title: '并发请求优化',
      body: '把串行 await 改成 Promise.all。',
    });
    older.timestamp = '2026-01-01T00:00:00.000Z';
    await store.upsertAsset(older);
    const newer = createKnowledgeAsset({
      id: 'k-2026-12-02-002',
      title: '发布流程',
      body: '发布前检查 checklist，偶尔提到并发请求。',
    });
    newer.timestamp = '2026-12-01T00:00:00.000Z';
    await store.upsertAsset(newer);
    const hits = await store.fulltextRanked({ query: '并发请求', limit: 5 });
    expect(hits[0]?.asset.id).toBe('k-2026-12-02-001');
    expect(hits[0]!.score).toBeGreaterThan(hits[1]!.score);
  });

  it('given a filter when ranking then filtered rows are dropped before truncation', async () => {
    for (let i = 1; i <= 5; i++) {
      await store.upsertAsset(
        createKnowledgeAsset({
          id: `k-2026-12-02-00${i}`,
          title: `召回 优化 ${i}`,
          project: i === 5 ? 'other' : 'kmind',
          body: '召回优化',
        }),
      );
    }
    const hits = await store.fulltextRanked({ query: '召回', project: 'other', limit: 1 });
    expect(hits.map((h) => h.asset.id)).toEqual(['k-2026-12-02-005']);
  });

  it('given scenario metadata when querying the scenario words then the card matches via scenario column', async () => {
    await store.upsertAsset(
      createKnowledgeAsset({
        id: 'k-2026-12-02-001',
        title: '模式卡',
        type: 'best_practice',
        body: '## 适用场景\n多请求并行 I/O 时\n## 适用边界\n有序依赖不可并行',
      }),
    );
    const hits = await store.fulltextRanked({ query: '并行', limit: 5 });
    expect(hits).toHaveLength(1);
  });

  it('given sectioned body when chunkMatches then the matching section is returned', async () => {
    await store.upsertAsset(
      createKnowledgeAsset({
        id: 'k-2026-12-02-001',
        title: '向量',
        body: '## 背景\n语义通道失效的原因说明\n## 修复\n按 content_hash 复用旧向量再重新嵌入',
      }),
    );
    const chunks = await store.chunkMatches('复用旧向量', { limit: 3 });
    expect(chunks[0]?.heading).toBe('修复');
  });

  it('given anchors and backtick spans when upserting then anchor index and entities are populated', async () => {
    await store.upsertAsset(
      createKnowledgeAsset({
        id: 'k-2026-12-02-001',
        title: '重建',
        body: '调用 `rebuildFromMarkdown` 时设置 `embedding.provider`。\n## 代码锚点\n- `packages/core/src/storage/sqlite-store.ts` · `rebuildFromMarkdown`',
      }),
    );
    const anchors = await store.listAnchorRows();
    expect(anchors).toEqual([
      {
        assetId: 'k-2026-12-02-001',
        file: 'packages/core/src/storage/sqlite-store.ts',
        symbol: 'rebuildfrommarkdown',
      },
    ]);
    const entities = await store.entitiesForAsset('k-2026-12-02-001');
    expect(entities.map((e) => e.type)).toEqual(
      expect.arrayContaining(['file', 'symbol', 'config_key']),
    );
  });

  it('given a related id that is not in the index when upserting then the dangling edge is skipped', async () => {
    await store.upsertAsset(
      createKnowledgeAsset({
        id: 'k-2026-12-02-001',
        title: '悬空引用',
        body: 'related 指向已删除的卡。',
        related: ['k-2026-11-10-021'],
      }),
    );
    expect(await store.getRelated('k-2026-12-02-001')).toEqual([]);
  });
});
