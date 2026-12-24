import { describe, expect, it } from 'vitest';
import {
  assessLeadSummary,
  assessPatternContract,
  classifyExperienceDraft,
  extractCanonicalFields,
  extractLeadSummary,
  extractPatternSections,
  patternMetadataFromContent,
  scenarioMatchBoost,
  titleMatchBoost,
  buildPatternSearchBlob,
} from './pattern-contract.js';
import type { KnowledgeAsset } from '@kmind/shared';

const richBody = `## 适用场景
多个互不依赖的 HTTP/DB 请求被写成串行 await，尾延迟叠加时。

## 适用边界
有硬数据依赖或必须保序时不能无上限并行；下游限流需有界扇出。

## 实现方式
1. 识别无依赖请求
2. 使用 Promise.all 或有界并发
3. 聚合错误与超时

## 注意事项
扇出可能打满下游；失败策略选 allSettled 或快速失败。

## 红线规避
禁止有依赖却硬并行；禁止无上限并发。

## 验证方式
对比改造前后列表接口 P95。
`;

function stubAsset(
  partial: Partial<KnowledgeAsset> & Pick<KnowledgeAsset, 'type' | 'title' | 'body'>,
): KnowledgeAsset {
  return {
    id: 'k-2026-12-11-001-abcd',
    project: 'personal',
    status: 'draft',
    confidence: 0.8,
    timestamp: new Date().toISOString(),
    ontologyClass: 'Practice',
    source: { terminal: 'manual', rawPath: 'manual/x.jsonl' },
    context: { decision: partial.title },
    tags: [],
    related: [],
    links: [],
    metadata: {},
    expiresAt: undefined,
    ...partial,
  } as KnowledgeAsset;
}

describe('pattern-contract', () => {
  it('extracts scenario and boundary sections', () => {
    const s = extractPatternSections(richBody);
    expect(s.scenario).toMatch(/串行 await/);
    expect(s.boundary).toMatch(/有界扇出/);
    expect(s.verification).toMatch(/P95/);
  });

  it('rejects transferable types without scenario sections', () => {
    const r = assessPatternContract(
      '## 实现方式\n做一点\n\n## 注意事项\nx\n\n## 红线规避\ny\n',
      'best_practice',
    );
    expect(r.ok).toBe(false);
    expect(r.reasons.some((x) => x.includes('适用场景'))).toBe(true);
  });

  it('accepts complete pattern body', () => {
    const r = assessPatternContract(richBody, 'best_practice');
    expect(r.ok).toBe(true);
  });

  it('writes metadata summaries', () => {
    const meta = patternMetadataFromContent(richBody);
    expect(meta.scenario).toMatch(/串行/);
    expect(meta.boundary).toMatch(/限流/);
  });

  it('given lead paragraph when extracting canonical fields then returns summary and sections', () => {
    const body = `串行 await 叠加尾延迟时，把无依赖请求改成有界并行。\n\n${richBody}`;
    expect(extractLeadSummary(body)).toMatch(/有界并行/);
    const fields = extractCanonicalFields(body, 'best_practice');
    expect(fields.summary).toMatch(/有界并行/);
    expect(fields.scenario).toMatch(/串行 await/);
    expect(fields.verification).toMatch(/P95/);
    expect(patternMetadataFromContent(body, 'best_practice').summary).toMatch(
      /有界并行/,
    );
  });

  it('given concept body when extracting canonical fields then uses 定义 as scenario', () => {
    const body =
      '订单完成指支付成功且全部子单签收。\n\n## 定义\n拆单后必须全部子单签收才算完成。\n\n## 易混淆对象\n发货单签收不等于订单完成。\n';
    const fields = extractCanonicalFields(body, 'concept');
    expect(fields.scenario).toMatch(/全部子单签收/);
    expect(fields.boundary).toMatch(/发货单签收/);
  });

  it('given body starting at heading when assessing lead then rejects', () => {
    const r = assessLeadSummary(richBody);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/一句话结论/);
  });

  it('boosts score when query hits scenario', () => {
    const asset = stubAsset({
      type: 'best_practice',
      project: 'personal',
      title: '多独立请求并行化',
      body: richBody,
      metadata: patternMetadataFromContent(richBody),
    });
    expect(scenarioMatchBoost('多请求 并行 串行 await', asset)).toBeGreaterThan(
      1.1,
    );
    expect(scenarioMatchBoost('完全无关的词zzz', asset)).toBe(1);
  });

  it('given title overlap when boosting then titled card wins over a generic scenario hit', () => {
    const titled = stubAsset({
      type: 'architecture_design',
      title: '个人经验 git mine：注册列表',
      body: '从注册仓库挖掘经验。',
    });
    const generic = stubAsset({
      type: 'pitfall',
      title: '写入闸门不一致',
      body: richBody,
      metadata: patternMetadataFromContent(richBody),
    });
    expect(titleMatchBoost('从个人 git 历史挖掘经验', titled)).toBeGreaterThan(
      titleMatchBoost('从个人 git 历史挖掘经验', generic),
    );
  });

  it('builds searchable blob including scenario', () => {
    const blob = buildPatternSearchBlob({
      body: richBody,
      metadata: patternMetadataFromContent(richBody),
    });
    expect(blob).toMatch(/适用场景/);
    expect(blob).toMatch(/串行/);
  });

  it('given metadata and body scenario when building blob then indexes scenario once', () => {
    const blob = buildPatternSearchBlob({
      body: richBody,
      type: 'best_practice',
      metadata: patternMetadataFromContent(richBody),
    });
    expect(blob.match(/串行 await/g)?.length).toBe(1);
  });

  it('classifies incomplete drafts', () => {
    const asset = stubAsset({
      type: 'best_practice',
      project: 'personal',
      status: 'draft',
      title: 'feat: wip',
      body: '## 实现方式\nshort\n',
    });
    expect(classifyExperienceDraft(asset).kind).toBe('incomplete');
  });
});
