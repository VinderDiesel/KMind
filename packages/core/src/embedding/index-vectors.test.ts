import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createKnowledgeAsset, resetFactoryCounters } from '@kmind/shared';
import { SqliteStore } from '../storage/sqlite-store.js';
import { MarkdownStore } from '../storage/markdown-store.js';
import { NgramHashEmbedder } from './ngram-embedder.js';
import { backfillMissingVectors, indexAssetVectors } from './index-vectors.js';
import type { Embedder } from './types.js';

class CountingEmbedder implements Embedder {
  readonly local = true;
  readonly minSimilarity = 0;
  calls = 0;
  private readonly inner: NgramHashEmbedder;
  constructor(
    readonly id: string,
    readonly dimension = 64,
  ) {
    this.inner = new NgramHashEmbedder(dimension);
  }
  async embed(text: string): Promise<Float32Array> {
    this.calls += 1;
    return this.inner.embed(text);
  }
  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    this.calls += texts.length;
    return this.inner.embedBatch(texts);
  }
}

class FailingEmbedder implements Embedder {
  readonly id = 'broken:1';
  readonly dimension = 8;
  readonly minSimilarity = 0;
  readonly local = false;
  async embed(): Promise<Float32Array> {
    throw new Error('offline');
  }
  async embedBatch(): Promise<Float32Array[]> {
    throw new Error('offline');
  }
}

const SECTIONED_BODY = [
  '## 背景',
  'reindex 会清空 knowledge_vectors 表，语义通道随之失效。',
  '## 正确做法',
  '重建时按 content_hash 复用旧向量，变化的卡才重新 embed。',
].join('\n');

describe('vector indexing on rebuild', () => {
  let dir: string;
  let knowledgeDir: string;
  let store: SqliteStore;
  let md: MarkdownStore;

  beforeEach(async () => {
    resetFactoryCounters();
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-vec-'));
    knowledgeDir = path.join(dir, 'knowledge');
    md = new MarkdownStore(knowledgeDir);
    store = new SqliteStore(path.join(dir, 'index.db'));
    await store.migrate();
    await md.write(
      createKnowledgeAsset({ id: 'k-2026-12-01-001', title: '向量重建', body: SECTIONED_BODY }),
    );
    await md.write(
      createKnowledgeAsset({ id: 'k-2026-12-01-002', title: 'FTS 中文分词', body: '中文需要分词' }),
    );
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('given markdown when rebuildFromMarkdown then every card gets a vector of the embedder model', async () => {
    const embedder = new CountingEmbedder('test:a');
    const result = await store.rebuildFromMarkdown(knowledgeDir, { embedder });
    expect(result.assetCount).toBe(2);
    expect(result.vectors?.model).toBe('test:a');
    expect(result.vectors?.failed).toBe(0);
    expect(await store.vectorCoverage('test:a')).toEqual({ assets: 2, embedded: 2 });
    const rows = await store.vectorIndex('test:a');
    expect(rows.filter((r) => r.chunk).length).toBe(2);
  });

  it('given unchanged cards when rebuilding twice then vectors are reused without embedding', async () => {
    const embedder = new CountingEmbedder('test:a');
    await store.rebuildFromMarkdown(knowledgeDir, { embedder });
    const firstCalls = embedder.calls;
    const second = await store.rebuildFromMarkdown(knowledgeDir, { embedder });
    expect(embedder.calls).toBe(firstCalls);
    expect(second.vectors?.embedded).toBe(0);
    expect(second.vectors?.reused).toBe(4);
    expect(await store.vectorCoverage('test:a')).toEqual({ assets: 2, embedded: 2 });
  });

  it('given one edited body when rebuilding then only that card is re-embedded', async () => {
    const embedder = new CountingEmbedder('test:a');
    await store.rebuildFromMarkdown(knowledgeDir, { embedder });
    const edited = createKnowledgeAsset({
      id: 'k-2026-12-01-002',
      title: 'FTS 中文分词',
      body: '中文需要分词，并改用 bm25 排序',
    });
    await md.write(edited);
    const result = await store.rebuildFromMarkdown(knowledgeDir, { embedder });
    expect(result.vectors?.embedded).toBe(1);
    expect(result.vectors?.reused).toBe(3);
  });

  it('given a different model when rebuilding then every vector is re-embedded under the new id', async () => {
    await store.rebuildFromMarkdown(knowledgeDir, { embedder: new CountingEmbedder('test:a') });
    const next = new CountingEmbedder('test:b');
    const result = await store.rebuildFromMarkdown(knowledgeDir, { embedder: next });
    expect(result.vectors?.reused).toBe(0);
    expect(result.vectors?.embedded).toBe(4);
    expect(await store.vectorCoverage('test:b')).toEqual({ assets: 2, embedded: 2 });
    expect(await store.vectorCoverage('test:a')).toEqual({ assets: 2, embedded: 0 });
  });

  it('given embedder null when rebuilding then no vectors are written', async () => {
    const result = await store.rebuildFromMarkdown(knowledgeDir, { embedder: null });
    expect(result.vectors).toBeNull();
    expect((await store.getVectors()).length).toBe(0);
  });

  it('given failing embedder when rebuilding then assets stay indexed and failures are counted', async () => {
    const result = await store.rebuildFromMarkdown(knowledgeDir, { embedder: new FailingEmbedder() });
    expect(result.assetCount).toBe(2);
    expect(result.vectors?.failed).toBe(4);
    expect(result.vectors?.error).toContain('offline');
    expect(await store.countAssets()).toBe(2);
  });

  it('given cards without vectors when backfillMissingVectors then coverage becomes complete', async () => {
    await store.rebuildFromMarkdown(knowledgeDir, { embedder: null });
    const embedder = new CountingEmbedder('test:c');
    const result = await backfillMissingVectors(store, embedder);
    expect(result?.embedded).toBe(4);
    expect(await backfillMissingVectors(store, embedder)).toBeNull();
  });

  it('given explicit asset list when indexAssetVectors without chunks then only asset vectors exist', async () => {
    await store.rebuildFromMarkdown(knowledgeDir, { embedder: null });
    const assets = await store.queryAssets({ limit: 10 });
    const result = await indexAssetVectors(store, new CountingEmbedder('test:d'), assets, {
      chunkVectors: false,
    });
    expect(result.embedded).toBe(2);
    expect((await store.vectorIndex('test:d')).every((r) => !r.chunk)).toBe(true);
  });
});

describe('legacy index migration', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-legacy-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('given a pre-segmentation index when migrate then FTS is rebuilt and Chinese queries match', async () => {
    const dbPath = path.join(dir, 'index.db');
    const fresh = new SqliteStore(dbPath);
    await fresh.migrate();
    await fresh.upsertAsset(
      createKnowledgeAsset({ id: 'k-2026-12-01-003', title: '索引重建', body: 'sqlite 索引重建漏文件' }),
    );
    fresh.close();

    const raw = new DatabaseSync(dbPath);
    raw.exec('DROP TABLE knowledge_fts');
    raw.exec(
      "CREATE VIRTUAL TABLE knowledge_fts USING fts5(id UNINDEXED, title, body, tags, tokenize='porter unicode61')",
    );
    raw.exec("DELETE FROM index_meta WHERE key = 'derived_version'");
    raw.close();

    const migrated = new SqliteStore(dbPath);
    await migrated.migrate();
    const hits = await migrated.fulltextRanked({ query: '索引', limit: 5 });
    expect(hits.map((h) => h.asset.id)).toEqual(['k-2026-12-01-003']);
    migrated.close();
  });
});
