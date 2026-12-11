import { z } from 'zod';
import {
  GENERAL_INDUSTRY_ID,
  KnowledgeTypeIdSchema,
  PERSONAL_EXPERIENCE_PROJECT,
  type GitChangeUnit,
  type KnowledgeType,
} from '@kmind/shared';
import type { LlmClient } from '../llm/types.js';
import { assessCaptureQuality } from '../compiler/capture-quality.js';
import type { AssetTypeRegistry } from '../asset-types/registry.js';

export interface MineDraftCard {
  title: string;
  type: KnowledgeType;
  content: string;
  language: string;
  industry: string;
  confidence: number;
  decidedBy: 'llm' | 'rule';
}

const LlmDraftSchema = z.object({
  title: z.string().min(1).max(200),
  type: KnowledgeTypeIdSchema,
  content: z.string().min(1),
  language: z.string().min(1).optional(),
  industry: z.string().min(1).optional(),
  confidence: z.number().min(0).max(1).optional(),
});

/**
 * Build a draft experience card from a git change unit (LLM preferred).
 */
export async function draftFromGitChangeUnit(
  unit: GitChangeUnit,
  options: {
    llm?: LlmClient | null;
    assetTypes?: AssetTypeRegistry;
    minConfidence?: number;
  } = {},
): Promise<MineDraftCard | null> {
  const language = unit.languageHint ?? 'general';
  const industry = unit.industryHint ?? GENERAL_INDUSTRY_ID;
  const minConfidence = options.minConfidence ?? 0.55;

  if (options.llm) {
    try {
      const llmDraft = await draftWithLlm(options.llm, unit, language, industry);
      if (llmDraft && llmDraft.confidence >= minConfidence) {
        const gated = gateDraft(llmDraft, options.assetTypes);
        if (gated) return gated;
      }
    } catch {
      /* fall through to rules */
    }
  }

  const ruleDraft = draftWithRules(unit, language, industry);
  if (ruleDraft.confidence < minConfidence) return null;
  return gateDraft(ruleDraft, options.assetTypes);
}

async function draftWithLlm(
  llm: LlmClient,
  unit: GitChangeUnit,
  language: string,
  industry: string,
): Promise<MineDraftCard | null> {
  const evidence = unit.files
    .slice(0, 8)
    .map(
      (f) =>
        `### ${f.path} (${f.status})${f.truncated ? ' [truncated]' : ''}\n\`\`\`diff\n${f.patch}\n\`\`\``,
    )
    .join('\n\n');

  const system = [
    '你是资深工程师，从 git diff 提炼「可复用的个人工程经验」。',
    '只输出 JSON 对象，字段: title, type, content, language, industry, confidence。',
    'type 只能是: pitfall, problem_solution, best_practice, tool_usage, code_snippet 之一。',
    'content 必须是 Markdown，含 ## 实现方式 / ## 注意事项 / ## 红线规避，写清前后差异与可执行步骤。',
    '禁止编造 diff 中没有的路径或符号；不确定就降低 confidence。',
  ].join('\n');

  const user = [
    `仓库: ${unit.repoRoot}`,
    `变更: ${unit.kind}${unit.commitSha ? ` ${unit.commitSha}` : ''}`,
    `标题线索: ${unit.subject}`,
    `建议 language=${language} industry=${industry}`,
    '',
    'Diff 证据:',
    evidence.slice(0, 18_000),
  ].join('\n');

  const raw = await llm.chat(
    [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    { json: true },
  );

  const json = extractJsonObject(raw);
  if (!json) return null;
  const parsed = LlmDraftSchema.safeParse(json);
  if (!parsed.success) return null;

  return {
    title: parsed.data.title,
    type: parsed.data.type,
    content: parsed.data.content,
    language: parsed.data.language ?? language,
    industry: parsed.data.industry ?? industry,
    confidence: parsed.data.confidence ?? 0.7,
    decidedBy: 'llm',
  };
}

function draftWithRules(
  unit: GitChangeUnit,
  language: string,
  industry: string,
): MineDraftCard {
  const paths = unit.files.map((f) => f.path).slice(0, 8);
  const subject = unit.subject || '代码变更经验';
  const type: KnowledgeType = /fix|bug|hotfix|revert|踩坑|panic/i.test(subject)
    ? 'pitfall'
    : /refactor|optimi|perf|清理/i.test(subject)
      ? 'best_practice'
      : 'problem_solution';

  const hunks = unit.files
    .slice(0, 3)
    .map((f) => {
      const lines = f.patch
        .split('\n')
        .filter((l) => l.startsWith('+') || l.startsWith('-'))
        .slice(0, 20)
        .join('\n');
      return `- \`${f.path}\` (${f.status})\n\`\`\`diff\n${lines}\n\`\`\``;
    })
    .join('\n');

  const content = [
    '## 实现方式',
    `来源：${unit.kind}${unit.commitSha ? ` commit \`${unit.commitSha.slice(0, 8)}\`` : ' 工作区未提交变更'}。`,
    `主题：${subject}`,
    '关键路径：',
    ...paths.map((p) => `- \`${p}\``),
    '关键 diff 摘要：',
    hunks || '- （无文本 diff，可能是二进制或空变更）',
    '1. 对照上述路径的前后差异，确认意图与边界',
    '2. 用仓库内测试或 `git diff` / `git show` 复核',
    '',
    '## 注意事项',
    '本卡由规则从 git 变更降级生成，细节可能不完整；确认前请打开原 diff 核对。',
    `语言提示：${language}；行业桶：${industry}。`,
    '',
    '## 红线规避',
    '禁止在未读 diff 的情况下把本卡当最终方案；禁止把密钥/凭证写进经验正文。',
  ].join('\n');

  return {
    title: subject.slice(0, 180),
    type,
    content,
    language,
    industry,
    confidence: 0.58,
    decidedBy: 'rule',
  };
}

function gateDraft(
  draft: MineDraftCard,
  assetTypes?: AssetTypeRegistry,
): MineDraftCard | null {
  const typeDef = assetTypes?.get(draft.type);
  const quality = assessCaptureQuality(draft.content, draft.type, {
    title: draft.title,
    typeDef,
    incremental: false,
  });
  if (!quality.ok) {
    // Soften: keep as draft with lower confidence if only length issues mid-way
    if (draft.decidedBy === 'rule') return draft;
    return {
      ...draft,
      confidence: Math.min(draft.confidence, 0.6),
    };
  }
  return draft;
}

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1)) as unknown;
      } catch {
        return null;
      }
    }
    return null;
  }
}

export { PERSONAL_EXPERIENCE_PROJECT };
