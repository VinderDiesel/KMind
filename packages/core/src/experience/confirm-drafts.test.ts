import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PERSONAL_EXPERIENCE_PROJECT, type KnowledgeAsset } from '@kmind/shared';
import { createVault } from '../storage/vault.js';
import { SqliteStore } from '../storage/sqlite-store.js';
import { confirmExperienceDrafts } from './confirm-drafts.js';

const GOOD_BODY = `
中文查询为空时先核分词，确认目标卡能进入检索前 5。

## 适用场景
中文查询返回空，需要先核对全文分词而不是先加向量。

## 适用边界
只约束 FTS 派生列；Markdown 正文保持原样。

## 验证方式
运行 \`kmind search "中文召回"\`，确认目标卡进入前 5。

## 现象
中文场景词检索为空，用户以为库里没有卡。

## 根因
unicode61 不切分汉字，整句被当成一个 token。

## 实现方式
1. 在 \`packages/core/src/text/segment.ts\` 的 \`segmentText\` 先切分汉字。
2. 写入 FTS 与查询走同一套分词。
3. 用 \`kmind search\` 复核命中。

## 正确做法
写入与查询都先分词，再进 FTS；不要先上向量检索。
路径：\`packages/core/src/text/segment.ts\` 的 \`segmentText\`。
写入和查询必须走同一套分词，否则 FTS 列与查询词对不上。
不要先加向量检索来掩盖分词缺失；先用场景词跑检索。
回归时对照改造前后同一句中文查询的命中列表，确认目标卡进入前 5。
失败时检查派生列是否重建，以及 reindex 是否跳过了分词。

## 注意事项
只改 FTS 派生列，不要改 Markdown 正文。

## 红线规避
禁止在未分词的情况下把中文查询失败归因成库是空的。
`;

function draftAsset(
  partial: Partial<KnowledgeAsset> & Pick<KnowledgeAsset, 'id' | 'title' | 'body'>,
): KnowledgeAsset {
  return {
    id: partial.id,
    type: 'pitfall',
    title: partial.title,
    project: PERSONAL_EXPERIENCE_PROJECT,
    timestamp: '2026-12-24T00:00:00.000Z',
    status: 'draft',
    confidence: 0.8,
    expiresAt: null,
    ontologyClass: 'Pitfall',
    source: {
      terminal: 'manual',
      rawPath: `manual/${partial.id}.jsonl`,
      capturedAt: '2026-12-24T00:00:00.000Z',
    },
    context: {
      problem: partial.title,
      alternatives: [],
      decision: 'keep draft until confirmed',
      rationale: 'test',
      tradeOffs: [],
    },
    tags: [],
    related: [],
    links: [],
    body: partial.body,
    metadata: { language: 'typescript', industry: 'general' },
  };
}

describe('confirmExperienceDrafts', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-confirm-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('given placeholder verification when confirm then rejects promotion', async () => {
    const vault = createVault(dir);
    await vault.init();
    const store = new SqliteStore(vault.indexPath);
    await store.migrate();
    const asset = draftAsset({
      id: 'k-2026-12-24-001',
      title: '占位验证草稿',
      body: GOOD_BODY.replace(
        '运行 `kmind search "中文召回"`，确认目标卡进入前 5。',
        '确认前补充可核对证据。',
      ),
    });
    await store.upsertAsset(asset);

    const result = await confirmExperienceDrafts(vault, store, {
      ids: [asset.id],
    });

    expect(result.published).toEqual([]);
    expect(result.rejected[0]?.id).toBe(asset.id);
    expect(result.rejected[0]?.reasons.some((r) => r.includes('验证方式'))).toBe(
      true,
    );
    store.close();
  });

  it('given contracted draft when confirm then publishes with scenario metadata', async () => {
    const vault = createVault(dir);
    await vault.init();
    const store = new SqliteStore(vault.indexPath);
    await store.migrate();
    const asset = draftAsset({
      id: 'k-2026-12-24-002',
      title: '中文召回为空',
      body: GOOD_BODY,
    });
    await store.upsertAsset(asset);

    const result = await confirmExperienceDrafts(vault, store, {
      ids: [asset.id],
    });

    expect(result.published).toEqual([asset.id]);
    const published = await store.getAsset(asset.id);
    expect(published?.status).toBe('reviewed');
    expect(published?.metadata.scenario).toContain('中文查询返回空');
    store.close();
  });
});
