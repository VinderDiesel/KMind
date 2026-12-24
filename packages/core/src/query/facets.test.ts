import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createKnowledgeAsset, resetFactoryCounters } from '@kmind/shared';
import { SqliteStore } from '../storage/sqlite-store.js';
import { buildContextPack } from './context-pack.js';
import { routeScenario } from './scenario-router.js';
import { mmrSelect, tokenSimilarity } from './facets.js';
import type { SearchResult } from './types.js';

function hit(id: string, title: string, body: string, score: number): SearchResult {
  resetFactoryCounters();
  return {
    asset: createKnowledgeAsset({ id, title, body }),
    score,
    matchedBy: ['fulltext'],
  };
}

describe('routeScenario', () => {
  it('given a failure symptom when routing then troubleshoot pitfalls come first', () => {
    const route = routeScenario('coverage 报 broken_anchor 但符号其实存在');
    expect(route.intent).toBe('troubleshoot');
    expect(route.types[0]).toBe('pitfall');
  });

  it('given a how-to question when routing then tool usage comes first', () => {
    expect(routeScenario('怎么配置 embedding provider').intent).toBe('howto');
    expect(routeScenario('怎么配置 embedding provider').types[0]).toBe('tool_usage');
  });

  it('given an unmatched scenario when routing then the general mix is returned', () => {
    expect(routeScenario('索引').intent).toBe('general');
  });
});

describe('mmrSelect', () => {
  it('given two near-duplicate hits and one different hit when selecting two then the duplicate is skipped', () => {
    const a = hit('k-2026-12-04-001', '索引重建漏文件', 'reindex 之后向量被清空，需要按 content hash 复用。', 0.9);
    const b = hit('k-2026-12-04-002', '索引重建漏文件复现', 'reindex 之后向量被清空，需要按 content hash 复用。', 0.85);
    const c = hit('k-2026-12-04-003', '中文分词召回', 'unicode61 不分词，两字词查询为空。', 0.6);
    const picked = mmrSelect([a, b, c], 2);
    expect(picked.map((h) => h.asset.id)).toEqual(['k-2026-12-04-001', 'k-2026-12-04-003']);
  });

  it('given identical texts when measuring similarity then the score is 1', () => {
    expect(tokenSimilarity('索引重建', '索引重建')).toBe(1);
  });
});

describe('buildContextPack facets', () => {
  let dir: string;
  let store: SqliteStore;

  beforeEach(async () => {
    resetFactoryCounters();
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-facets-'));
    store = new SqliteStore(path.join(dir, 'index.db'));
    await store.migrate();
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('given a failure query when packing then intent and a pitfall facet are returned with the matching section', async () => {
    await store.upsertAsset(
      createKnowledgeAsset({
        id: 'k-2026-12-04-001',
        type: 'architecture_design',
        title: 'coverage 锚点校验',
        body: '## 实现方式\ncoverage 检查锚点文件是否存在。',
      }),
    );
    await store.upsertAsset(
      createKnowledgeAsset({
        id: 'k-2026-12-04-002',
        type: 'pitfall',
        title: '同名符号导致 coverage 误报',
        body: '## 现象\ncoverage 报 broken_anchor，但符号其实存在。\n## 修复\n用文件路径限定符号。',
      }),
    );
    const pack = await buildContextPack(store, {
      query: 'coverage 报 broken_anchor 失败',
      embedder: null,
      filterStale: false,
    });
    expect(pack.intent).toBe('troubleshoot');
    const pitfall = pack.facets?.find((f) => f.type === 'pitfall');
    const surfaced =
      pack.focus?.id === 'k-2026-12-04-002' ||
      pitfall?.items.some((i) => i.id === 'k-2026-12-04-002') === true;
    expect(surfaced).toBe(true);
    const sections =
      pack.focus?.id === 'k-2026-12-04-002'
        ? pack.focus.matchedSections
        : pitfall?.items.find((i) => i.id === 'k-2026-12-04-002')?.matchedSections;
    expect(sections?.[0]?.heading).toBeTruthy();
  });
});
