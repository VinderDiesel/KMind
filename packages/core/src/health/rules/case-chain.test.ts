import { describe, expect, it } from 'vitest';
import { createKnowledgeAsset, resetFactoryCounters } from '@kmind/shared';
import { checkCaseChain } from './case-chain.js';

const BODY = `
## 适用场景
方案卡没有挂到对应 problem，案例无法走到验证。

## 适用边界
只检查 solves / verifies 链接，不自动补 outcome。
`;

describe('checkCaseChain', () => {
  it('given problem_solution without solves when checked then medium issue', () => {
    resetFactoryCounters();
    const card = createKnowledgeAsset({
      title: '只有方案',
      type: 'problem_solution',
      project: 'demo',
      body: BODY,
    });
    const issues = checkCaseChain([card]);
    expect(issues.some((i) => i.rule === 'case_chain')).toBe(true);
    expect(issues[0]?.severity).toBe('medium');
    expect(issues[0]?.assetId).toBe(card.id);
  });

  it('given closed problem solution outcome when checked then no issue', () => {
    resetFactoryCounters();
    const problem = createKnowledgeAsset({
      id: 'k-2026-12-24-001-aaaa',
      title: '召回为空',
      type: 'problem',
      project: 'demo',
      body: '## 现象\n中文查询返回空。\n',
    });
    const solution = createKnowledgeAsset({
      id: 'k-2026-12-24-002-aaaa',
      title: '先分词再检索',
      type: 'problem_solution',
      project: 'demo',
      body: BODY,
      links: [{ id: problem.id, relation: 'solves' }],
    });
    const outcome = createKnowledgeAsset({
      id: 'k-2026-12-24-003-aaaa',
      title: '分词后可召回',
      type: 'outcome',
      project: 'demo',
      body: '## 验证\nkmind search 中文场景词命中目标卡。\n',
      links: [{ id: solution.id, relation: 'verifies' }],
    });
    expect(checkCaseChain([problem, solution, outcome])).toEqual([]);
  });
});
