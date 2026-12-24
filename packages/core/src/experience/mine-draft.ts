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
import { isPatternTransferableType } from './pattern-contract.js';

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
    '你是资深工程师，从 git diff 提炼「可跨项目复用的个人工程模式」。',
    '只输出 JSON 对象，字段: title, type, content, language, industry, confidence。',
    'type 只能是: pitfall, problem_solution, best_practice, tool_usage, code_snippet 之一。',
    'title 必须是场景化短句（如「多独立请求并行化：消除串行 await 瀑布」），禁止「仓库名 + commit 摘要」流水账，禁止只写文件名。',
    'content 必须是 Markdown：首个 ## 之前先写不超过 160 字的一句话结论，然后按顺序包含这些 H2：',
    '## 适用场景',
    '## 适用边界',
    '## 实现方式 / ## 注意事项 / ## 红线规避',
    '必须含 ## 验证方式，写可核对的命令、指标或前后对比；禁止「待补充」。',
    '从 diff 抽象可迁移模式；禁止编造 diff 中没有的路径或符号；不确定就降低 confidence。',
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
    : 'best_practice';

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

  const scenarioHint = inferScenarioHint(subject, paths);
  const title = scenarioTitle(subject, type);

  const content = [
    `${title}：${scenarioHint}`.slice(0, 160),
    '',
    '## 适用场景',
    scenarioHint,
    '',
    '## 适用边界',
    inferBoundaryHint(subject, paths),
    '',
    '## 实现方式',
    `来源：${unit.kind}${unit.commitSha ? ` commit \`${unit.commitSha.slice(0, 8)}\`` : ' 工作区未提交变更'}。`,
    `主题线索：${subject}`,
    '相关路径：',
    ...paths.map((p) => `- \`${p}\``),
    '相关 diff 摘要：',
    hunks || '- （无文本 diff，可能是二进制或空变更）',
    '1. 对照上述路径的前后差异，抽象可复用步骤（勿只复述文件名）',
    '2. 用仓库内测试或 `git diff` / `git show` 复核',
    '',
    '## 注意事项',
    '本卡由规则从 git 变更降级生成，细节可能不完整；晋升前请补全场景与边界表述。',
    `语言提示：${language}；行业桶：${industry}。`,
    '',
    '## 红线规避',
    '禁止在未读 diff 的情况下把本卡当最终方案；禁止把密钥/凭证写进经验正文；禁止标题只写仓库/commit 流水。',
    '',
    '## 验证方式',
    '用 `git show` 或仓库内测试命令复核该 diff；没有前后对比证据时不要把本卡当已验证方案。',
  ].join('\n');

  return {
    title: title.slice(0, 180),
    type,
    content,
    language,
    industry,
    confidence: 0.58,
    decidedBy: 'rule',
  };
}

function inferBoundaryHint(subject: string, paths: string[]): string {
  const pathHint =
    paths.slice(0, 3).map((p) => `\`${p}\``).join('、') || '相关源码路径';
  if (/parallel|Promise\.all|并发|并行|waterfall|串行/i.test(subject)) {
    return '有硬数据依赖、必须保序、或下游无容量保护时，不能无上限并行。';
  }
  return `只在再次出现与「${subject.slice(0, 80)}」同类改动、且路径接近 ${pathHint} 时套用；一次性业务修补、生成代码和纯依赖升级不适用。规则草稿确认前须对照原 diff。`;
}

function inferScenarioHint(subject: string, paths: string[]): string {
  if (/parallel|Promise\.all|并发|并行|waterfall|串行/i.test(subject)) {
    return '多个互不依赖的 I/O/HTTP/DB 请求被写成串行 await，导致尾延迟叠加；需要并行或有界扇出时套用。';
  }
  if (/perf|optimi|性能|慢查询|p95|latency/i.test(subject)) {
    return '同类性能问题再次出现（延迟/吞吐变差）且改动意图是优化路径而非一次性业务修补时套用。';
  }
  if (/fix|bug|hotfix|踩坑|panic/i.test(subject)) {
    return `再次遇到与「${subject.slice(0, 80)}」同类失败模式时套用；对照相关路径：${paths.slice(0, 3).map((p) => `\`${p}\``).join('、') || '（见实现方式）'}。`;
  }
  return `当再次出现与「${subject.slice(0, 100)}」同类工程场景时套用本卡做法；相关路径仅作实例锚点，勿当成唯一仓库专属流程。`;
}

function scenarioTitle(subject: string, type: KnowledgeType): string {
  const cleaned = subject
    .replace(/^(feat|fix|chore|docs|refactor|perf|test)(\([^)]*\))?:\s*/i, '')
    .trim();
  if (/parallel|Promise\.all|并发|并行/i.test(subject)) {
    return '多独立请求并行化：消除串行 await 瀑布';
  }
  if (type === 'pitfall') {
    return `踩坑模式：${cleaned.slice(0, 120) || '同类失败复现与规避'}`;
  }
  if (type === 'best_practice') {
    return `可复用做法：${cleaned.slice(0, 120) || '工程最佳实践'}`;
  }
  return `解法模式：${cleaned.slice(0, 120) || '问题解决方案'}`;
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
    personalPattern: isPatternTransferableType(draft.type),
  });
  if (!quality.ok) {
    // Rule drafts that fail the write gate are dropped; LLM drafts stay with lower confidence.
    if (draft.decidedBy === 'rule') return null;
    return {
      ...draft,
      confidence: Math.min(draft.confidence, 0.6),
    };
  }
  return draft;
}

const LOCKFILE = /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|Cargo\.lock|go\.sum)$/;

/**
 * Lockfile-only or empty diffs do not become experience drafts.
 */
export function isLowSignalMineUnit(unit: GitChangeUnit): boolean {
  if (unit.files.length === 0) return true;
  return unit.files.every((file) => LOCKFILE.test(file.path));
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
