import { DEFAULT_AUTO_REVIEW_RUBRIC } from '@kmind/shared';
import type { LlmPrompter } from './llm-interactive.js';

/**
 * Ask for an auto-review rubric.
 * Enter (empty) always resolves to {@link DEFAULT_AUTO_REVIEW_RUBRIC}
 * — never re-adopts a previously saved custom/legacy string via defaultValue.
 * @returns trimmed rubric, or null when cancelled
 */
export async function promptAutoReviewRubric(
  prompter: LlmPrompter,
  existingRaw: string,
): Promise<string | null> {
  const existing = existingRaw.trim();
  if (existing && existing !== DEFAULT_AUTO_REVIEW_RUBRIC) {
    say('[kmind] 已有旧标准；回车将升级为内置通用标准（输入自定义可覆盖）');
    say(`[kmind] 旧标准预览：${previewRubric(existing)}`);
  }

  const rubricRaw = await prompter.text(
    '自动 review 标准（回车=内置通用标准；Esc=不启用）',
    {
      placeholder: '回车采用内置分层标准；或粘贴自定义',
      validate: (value) => {
        const t = value.trim();
        if (!t) return null;
        return t.length >= 8 ? null : '自定义至少 8 个字';
      },
    },
  );
  if (rubricRaw === null) return null;

  const rubric = rubricRaw.trim() || DEFAULT_AUTO_REVIEW_RUBRIC;
  if (rubric.length < 8) return null;

  if (!rubricRaw.trim()) {
    say(
      existing && existing !== DEFAULT_AUTO_REVIEW_RUBRIC
        ? '[kmind] 已升级为内置通用审稿标准（分层：通过/拒绝/输出）'
        : '[kmind] 采用内置通用审稿标准（分层：通过/拒绝/输出）',
    );
  }
  return rubric;
}

function previewRubric(text: string): string {
  const first = text.split('\n').map((l) => l.trim()).find(Boolean) ?? text;
  return first.length > 80 ? `${first.slice(0, 77)}…` : first;
}

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}
