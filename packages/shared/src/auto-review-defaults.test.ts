import { describe, expect, it } from 'vitest';
import { DEFAULT_AUTO_REVIEW_RUBRIC } from './auto-review-defaults.js';

describe('DEFAULT_AUTO_REVIEW_RUBRIC', () => {
  it('given builtin rubric when inspect then is layered and within schema max', () => {
    expect(DEFAULT_AUTO_REVIEW_RUBRIC.length).toBeGreaterThan(80);
    expect(DEFAULT_AUTO_REVIEW_RUBRIC.length).toBeLessThanOrEqual(4000);
    expect(DEFAULT_AUTO_REVIEW_RUBRIC).toContain('# 升知识审稿标准');
    expect(DEFAULT_AUTO_REVIEW_RUBRIC).toContain('## 通过');
    expect(DEFAULT_AUTO_REVIEW_RUBRIC).toContain('## 拒绝');
    expect(DEFAULT_AUTO_REVIEW_RUBRIC).toContain('## 输出约束');
    expect(DEFAULT_AUTO_REVIEW_RUBRIC).toContain('一卡一事');
    expect(DEFAULT_AUTO_REVIEW_RUBRIC).not.toMatch(/总之|首先需要注意的是/);
  });
});
