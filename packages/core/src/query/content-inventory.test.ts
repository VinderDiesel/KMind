import { describe, expect, it } from 'vitest';
import { createKnowledgeAsset } from '@kmind/shared';
import { assessProjectCoverage } from './coverage.js';
import {
  applyContentInventory,
  buildRewritePacket,
  duplicateCaptureReason,
  inventoryProjectContent,
  parseFeatureTreeInventory,
} from './content-inventory.js';

const BODY = `
## 适用场景
重建索引之后语义检索突然变差，需要核对向量是否还在。

## 适用边界
只约束索引重建；删库后的首次重建必然全量 embed。

## 验证方式
第二次重建 reused 增加，换模型必须重新 embed。

## 实现方式
1. 运行 \`kmind reindex\` 后查询 knowledge_vectors 的 model。
2. 对照 packages/core/src/embedding/index-vectors.ts 的 indexAssetVectors。

## 注意事项
远程 embed 失败不能当成已复用。

## 红线规避
禁止混用不同 model 的向量。
`;

describe('content inventory', () => {
  it('given empty feature-tree todo row when parsed then lists the gap', () => {
    const tree = parseFeatureTreeInventory(`
| 功能点 | 状态 |
| | todo |
## Bootstrap
<!-- kmind:bootstrap-dig-tasks:start -->
| 模块设计 | todo |
<!-- kmind:bootstrap-dig-tasks:end -->
`);
    expect(tree.todos).toEqual(['空功能点行']);
  });

  it('given empty acceptance questions when inventory then answer_gap', () => {
    const tree = parseFeatureTreeInventory(`
## D. 验收题单
1.
2.
`);
    expect(tree.questions).toEqual([]);
    const report = inventoryProjectContent([], {
      project: 'kmind',
      featureTree: tree,
    });
    expect(report.gaps.some((g) => g.kind === 'answer_gap')).toBe(true);
    expect(report.answerability.score).toBeLessThan(100);
  });

  it('given transferable card without boundary when inventory then contract_gap', () => {
    const card = createKnowledgeAsset({
      title: '缺边界的坑',
      type: 'pitfall',
      project: 'kmind',
      body: BODY.replace(/## 适用边界[\s\S]*?## 验证方式/, '## 验证方式'),
    });
    const report = inventoryProjectContent([card], { project: 'kmind' });
    const gap = report.gaps.find((g) => g.kind === 'contract_gap');
    expect(gap?.severity).toBe('medium');
    expect(gap?.assetId).toBe(card.id);
  });

  it('given two cards with the same title when inventory then duplicate_gap', () => {
    const a = createKnowledgeAsset({
      title: '同一张坑',
      type: 'pitfall',
      project: 'kmind',
      body: BODY,
    });
    const b = createKnowledgeAsset({
      title: '同一张坑',
      type: 'pitfall',
      project: 'kmind',
      body: `${BODY}\n补充一句不同说明。`,
    });
    const report = inventoryProjectContent([a, b], { project: 'kmind' });
    expect(report.gaps.some((g) => g.kind === 'duplicate_gap')).toBe(true);
  });

  it('given problem_solution without solves when inventory then case_gap', () => {
    const card = createKnowledgeAsset({
      title: '只有方案',
      type: 'problem_solution',
      project: 'kmind',
      body: BODY,
    });
    const report = inventoryProjectContent([card], { project: 'kmind' });
    expect(report.gaps.some((g) => g.kind === 'case_gap')).toBe(true);
  });

  it('given medium inventory gap when applied then coverage is not complete', () => {
    const hub = createKnowledgeAsset({
      title: '系统知识总览',
      type: 'architecture_design',
      project: 'kmind',
      body: '## 导航\n- 子卡\n\n## 红线规避\n- 禁止只写总览\n',
      related: [],
    });
    const base = assessProjectCoverage([hub], { project: 'kmind' });
    const inventory = inventoryProjectContent([hub], {
      project: 'kmind',
      featureTree: { present: true, todos: [], questions: [] },
    });
    const merged = applyContentInventory(base, inventory);
    expect(merged.complete).toBe(false);
    expect(merged.issues.some((i) => i.code === 'answer_gap')).toBe(true);
  });

  it('given duplicate title when capture checked then returns existing id', () => {
    const existing = createKnowledgeAsset({
      title: '同一张坑',
      type: 'pitfall',
      project: 'kmind',
      body: BODY,
    });
    const reason = duplicateCaptureReason([existing], {
      title: '同一张坑',
      body: BODY,
      project: 'kmind',
    });
    expect(reason).toContain(existing.id);
  });

  it('given contract gap when packet built then asks for supersede not overwrite', () => {
    const packet = buildRewritePacket({
      kind: 'contract_gap',
      severity: 'medium',
      assetId: 'k-2026-12-24-001-ce5a',
      message: '缺边界',
      missing: ['适用边界'],
    });
    expect(packet.nextAction).toContain('supersedes');
    expect(packet.evidenceRule).toContain('禁止编造');
  });
});
