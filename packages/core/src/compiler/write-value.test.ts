import { describe, expect, it } from 'vitest';
import { assessCaptureQuality } from './capture-quality.js';
import {
  finalizeWriteValue,
  isActionableVerification,
  scoreWriteValue,
} from './write-value.js';

const BODY = `
中文查询为空时先核分词，不要先加向量检索。

## 适用场景
中文查询返回空，需要先核对全文分词而不是先加向量。

## 适用边界
只约束 FTS 派生列；Markdown 正文保持原样。

## 验证方式
运行 \`kmind search "中文召回"\`，确认目标卡进入前 5。

## 现象
中文场景词检索为空。

## 根因
unicode61 不切分汉字。

## 实现方式
1. 在 \`packages/core/src/text/segment.ts\` 的 \`segmentText\` 先切分汉字。
2. 写入 FTS 与查询走同一套分词。
3. 用 \`kmind search\` 复核命中。

## 正确做法
先分词再写入 FTS。路径是 \`packages/core/src/text/segment.ts\` 的 \`segmentText\`。
写入和查询必须走同一套分词，否则 FTS 列与查询词对不上。
不要先加向量检索来掩盖分词缺失；先用场景词跑 \`kmind search\`。
回归时对照改造前后同一句中文查询的命中列表，确认目标卡进入前 5。
失败时检查派生列是否重建，以及 \`kmind reindex\` 是否跳过了分词。

## 注意事项
只改 FTS 派生列，不要改 Markdown 正文。

## 红线规避
禁止在未分词的情况下把中文查询失败归因成“库是空的”。
`;

describe('write value', () => {
  it('given placeholder verification when checked then not actionable', () => {
    expect(isActionableVerification('确认前补充可核对证据（测试命令）。')).toBe(
      false,
    );
  });

  it('given command verification when checked then actionable', () => {
    expect(
      isActionableVerification('运行 `kmind search "中文召回"` 并核对命中。'),
    ).toBe(true);
  });

  it('given contracted pitfall when scored then value stays high', () => {
    const quality = assessCaptureQuality(BODY, 'pitfall', {
      title: '中文召回为空',
    });
    expect(quality.ok).toBe(true);
    expect(scoreWriteValue(BODY, 'pitfall', quality)).toBeGreaterThanOrEqual(85);
  });

  it('given duplicate conflict when finalized then write is rejected', () => {
    const quality = assessCaptureQuality(BODY, 'pitfall', {
      title: '中文召回为空',
    });
    const result = finalizeWriteValue(
      quality,
      ['与已有卡重复：k-1'],
      BODY,
      'pitfall',
    );
    expect(result.ok).toBe(false);
    expect(result.reasons.some((r) => r.includes('重复'))).toBe(true);
  });
});
