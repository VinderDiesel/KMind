import { describe, expect, it } from 'vitest';
import type { KMindConfig } from '@kmind/shared';
import {
  isPendingMineDraft,
  omitPendingMineDrafts,
  reviewMinedDraft,
} from './auto-review.js';
import type { MineDraftCard } from './mine-draft.js';

const draft: MineDraftCard = {
  title: '导出 b',
  type: 'problem_solution',
  content: [
    '## 实现方式',
    '在 `src/a.ts` 增加 `export const b = 2`，与已有 `a` 一起导出。',
    '1. 修改导出',
    '2. 用 `git show` 复核 diff',
    '3. 跑对应单测',
    '',
    '## 注意事项',
    '仅适用于本文件已有导出风格；不要顺手改无关模块。',
    '',
    '## 红线规避',
    '禁止把密钥写进导出常量。',
  ].join('\n'),
  language: 'typescript',
  industry: 'general',
  confidence: 0.8,
  decidedBy: 'llm',
};

function policy(
  overrides: Partial<KMindConfig['experience']['autoReview']> = {},
): KMindConfig['experience']['autoReview'] {
  return {
    enabled: true,
    definedAt: '2026-12-11T00:00:00.000Z',
    rubric: '只收可复用的工程经验',
    minConfidence: 0.7,
    requireQualityGate: false,
    allowRuleFallback: false,
    llmReview: false,
    promoteTo: 'reviewed',
    ...overrides,
  };
}

describe('auto-review', () => {
  it('given review job not defined when review then does not promote', async () => {
    const decision = await reviewMinedDraft({
      draft,
      policy: policy({ enabled: false, definedAt: undefined, rubric: '' }),
    });
    expect(decision.promote).toBe(false);
    expect(decision.reasons).toContain('auto_review_not_defined');
  });

  it('given defined gates when draft passes then promotes', async () => {
    const decision = await reviewMinedDraft({
      draft,
      policy: policy(),
    });
    expect(decision.promote).toBe(true);
    expect(decision.promoteTo).toBe('reviewed');
  });

  it('given rule card when fallback disallowed then stays draft', async () => {
    const decision = await reviewMinedDraft({
      draft: { ...draft, decidedBy: 'rule' },
      policy: policy(),
    });
    expect(decision.promote).toBe(false);
    expect(decision.reasons).toContain('rule_fallback_not_allowed');
  });

  it('given llm review required without client when review then stays draft', async () => {
    const decision = await reviewMinedDraft({
      draft,
      policy: policy({ llmReview: true }),
    });
    expect(decision.promote).toBe(false);
    expect(decision.reasons).toContain('llm_review_required');
  });

  it('given pending mine draft when search omit then drops it unless status asked', () => {
    const pending = {
      asset: { status: 'draft', metadata: { mineUnitId: 'commit:abc' } },
    };
    const published = {
      asset: { status: 'reviewed', metadata: { mineUnitId: 'commit:def' } },
    };
    expect(isPendingMineDraft(pending.asset)).toBe(true);
    expect(omitPendingMineDrafts([pending, published])).toEqual([published]);
    expect(omitPendingMineDrafts([pending], 'draft')).toEqual([pending]);
  });

  it('given pending bootstrap draft when search omit then drops it', () => {
    const pending = {
      asset: {
        status: 'draft',
        metadata: { bootstrapTaskId: 'dig-src', autoSource: 'bootstrap' },
      },
    };
    const promoted = {
      asset: {
        status: 'reviewed',
        metadata: { bootstrapTaskId: 'dig-src', autoSource: 'bootstrap' },
      },
    };
    expect(isPendingMineDraft(pending.asset)).toBe(true);
    expect(isPendingMineDraft(promoted.asset)).toBe(false);
    expect(omitPendingMineDrafts([pending, promoted])).toEqual([promoted]);
  });
});
