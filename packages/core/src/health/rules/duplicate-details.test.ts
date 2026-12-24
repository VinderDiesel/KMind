import { describe, expect, it } from 'vitest';
import { createKnowledgeAsset, resetFactoryCounters } from '@kmind/shared';
import { checkDuplicateDetails } from './duplicate-details.js';

const BODY = `
## 适用场景
同一标题被写成两张明细卡，召回无法判断该用哪张。

## 适用边界
只覆盖同项目同标题；跨项目同名不算重复。
`;

describe('checkDuplicateDetails', () => {
  it('given two cards with the same title when checked then one medium issue', () => {
    resetFactoryCounters();
    const a = createKnowledgeAsset({
      title: '同一张坑',
      type: 'pitfall',
      project: 'demo',
      body: BODY,
    });
    const b = createKnowledgeAsset({
      title: '同一张坑',
      type: 'pitfall',
      project: 'demo',
      body: `${BODY}\n补充一句。`,
    });
    const issues = checkDuplicateDetails([a, b]);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.rule).toBe('duplicate_detail');
    expect(issues[0]?.severity).toBe('medium');
  });

  it('given unique titles when checked then no issue', () => {
    resetFactoryCounters();
    const a = createKnowledgeAsset({
      title: '坑 A',
      type: 'pitfall',
      project: 'demo',
      body: BODY,
    });
    const b = createKnowledgeAsset({
      title: '坑 B',
      type: 'pitfall',
      project: 'demo',
      body: `${BODY}\n另一张卡。`,
    });
    expect(checkDuplicateDetails([a, b])).toEqual([]);
  });
});
