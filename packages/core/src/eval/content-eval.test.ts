import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createKnowledgeAsset, resetFactoryCounters } from '@kmind/shared';
import { SqliteStore } from '../storage/sqlite-store.js';
import { runContentEval } from './content-eval.js';

const BODY = `
## 适用场景
中文查询返回空，需要先查全文分词而不是先加向量。

## 适用边界
分词只作用于 FTS 派生列，Markdown 正文保持原样。

## 验证方式
kmind search 中文场景词能命中目标卡。

## 实现方式
1. 运行 \`kmind search "中文召回"\`。
2. 对照 packages/core/src/text/segment.ts 的 segmentText。

## 注意事项
旧索引不会自动换 token。

## 红线规避
禁止继续用未分词中文直接进 FTS。
`;

describe('runContentEval', () => {
  let dir: string;
  let store: SqliteStore;

  beforeEach(async () => {
    resetFactoryCounters();
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-content-eval-'));
    store = new SqliteStore(path.join(dir, 'index.db'));
    await store.migrate();
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('given empty acceptance questions when eval then gate fails', async () => {
    writeFileSync(
      path.join(dir, 'FEATURE_TREE.md'),
      '## D. 验收题单\n\n1.\n2.\n',
    );
    const report = await runContentEval({
      store,
      vaultRoot: dir,
      project: 'kmind',
      assets: [],
    });
    expect(report.pass).toBe(false);
    expect(report.failures.some((f) => f.includes('empty'))).toBe(true);
  });

  it('given answered question and contracted card when eval then gate passes', async () => {
    const card = createKnowledgeAsset({
      title: 'unicode61 不切中文导致召回为零',
      type: 'pitfall',
      project: 'kmind',
      body: BODY,
    });
    await store.upsertAsset(card);
    writeFileSync(
      path.join(dir, 'FEATURE_TREE.md'),
      '## D. 验收题单\n\n1. 中文召回为空怎么查\n',
    );
    const report = await runContentEval({
      store,
      vaultRoot: dir,
      project: 'kmind',
      assets: [card],
    });
    expect(report.cases[0]?.answered).toBe(true);
    expect(report.contractPassRate).toBe(1);
    expect(report.answerRate).toBe(1);
    expect(report.pass).toBe(true);
  });
});
