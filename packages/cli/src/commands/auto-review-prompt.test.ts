import { describe, expect, it } from 'vitest';
import { DEFAULT_AUTO_REVIEW_RUBRIC } from '@kmind/shared';
import type { SelectChoice } from '../prompt/interactive.js';
import { promptAutoReviewRubric } from './auto-review-prompt.js';
import type { LlmPrompter } from './llm-interactive.js';

function scripted(textAnswers: Array<string | null>): LlmPrompter {
  const text = [...textAnswers];
  return {
    async confirm() {
      return false;
    },
    async text(_m, options) {
      if (text.length === 0) return null;
      const next = text.shift()!;
      if (next === null) return null;
      return next.trim() || options?.defaultValue || '';
    },
    async select<T>(_m: string, _c: SelectChoice<T>[]) {
      return null;
    },
  };
}

describe('promptAutoReviewRubric', () => {
  it('given empty enter when legacy rubric exists then upgrades to builtin', async () => {
    const legacy =
      '只收有代码锚点的模块设计/流程/踩坑；拒绝空泛总览、密钥、无步骤流水账';
    const chunks: Buffer[] = [];
    const orig = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      chunks.push(Buffer.from(chunk));
      return true;
    }) as typeof process.stdout.write;
    try {
      const rubric = await promptAutoReviewRubric(scripted(['']), legacy);
      expect(rubric).toBe(DEFAULT_AUTO_REVIEW_RUBRIC);
      const out = Buffer.concat(chunks).toString('utf8');
      expect(out).toContain('已有旧标准');
      expect(out).toContain('已升级为内置通用审稿标准');
    } finally {
      process.stdout.write = orig;
    }
  });

  it('given custom text when prompted then keeps custom', async () => {
    const custom = '只收可复用的踩坑与可执行方案，拒绝空话';
    const rubric = await promptAutoReviewRubric(scripted([custom]), '');
    expect(rubric).toBe(custom);
  });

  it('given cancel when prompted then returns null', async () => {
    const rubric = await promptAutoReviewRubric(scripted([null]), 'old');
    expect(rubric).toBeNull();
  });
});
