import {
  PERSONAL_EXPERIENCE_PROJECT,
  type KnowledgeAsset,
  type KnowledgeType,
} from '@kmind/shared';
import { contentTokens } from '../text/segment.js';

/** Types that must be scenario-indexed for cross-project reuse. */
export const PATTERN_TRANSFERABLE_TYPES: ReadonlySet<KnowledgeType> = new Set([
  'best_practice',
  'pitfall',
  'problem_solution',
]);

const SCENARIO_H2 = /##\s*适用场景(?:\s|$)/m;
const BOUNDARY_H2 = /##\s*适用边界(?:\s|$)/m;
const VERIFY_H2 = /##\s*验证方式(?:\s|$)/m;

/** Brief / pack summary cap, shared with capture lead gate. */
export const LEAD_SUMMARY_MAX_CHARS = 160;
const LEAD_SUMMARY_MIN_CHARS = 12;

/** Types that must carry 适用场景 / 适用边界 on new writes (includes transferable). */
export const SCENARIO_INDEX_TYPES: ReadonlySet<string> = new Set([
  'best_practice',
  'pitfall',
  'problem_solution',
  'architecture_design',
  'tool_usage',
  'process_spec',
  'code_snippet',
]);

/** Existing headings that can seed the FTS scenario column without renaming. */
const TYPE_SCENARIO_HEADINGS: Record<string, string[]> = {
  problem: ['症状'],
  outcome: ['结果'],
  concept: ['定义'],
  incident: ['事件概述'],
};

const TYPE_BOUNDARY_HEADINGS: Record<string, string[]> = {
  concept: ['易混淆对象'],
  incident: ['影响面'],
};

export interface PatternSections {
  scenario?: string;
  boundary?: string;
  verification?: string;
}

/** Parsed retrieval fields for a card body. */
export interface CanonicalCardFields {
  summary?: string;
  scenario?: string;
  boundary?: string;
  verification?: string;
}

export interface PatternContractResult {
  ok: boolean;
  reasons: string[];
  hints: string[];
  sections: PatternSections;
}

/**
 * Whether this type requires 适用场景 / 适用边界 for personal pattern cards.
 */
export function isPatternTransferableType(type: string): boolean {
  return PATTERN_TRANSFERABLE_TYPES.has(type as KnowledgeType);
}

/**
 * Extract H2 section bodies for scenario / boundary / verification.
 */
export function extractPatternSections(content: string): PatternSections {
  const scenario = extractH2Body(content, '适用场景');
  const boundary = extractH2Body(content, '适用边界');
  const verification = extractH2Body(content, '验证方式');
  return {
    scenario: scenario || undefined,
    boundary: boundary || undefined,
    verification: verification || undefined,
  };
}

/**
 * Lead paragraph before the first `##`, stripped of markdown headings.
 * Empty when the body starts at a section heading.
 */
export function extractLeadSummary(content: string): string {
  const text = (content ?? '').trim();
  const idx = text.search(/^##\s/m);
  const head = (idx >= 0 ? text.slice(0, idx) : text).trim();
  return head
    .split('\n')
    .filter((line) => !/^#{1,6}\s/.test(line.trim()))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Whether a new non-overview card has a usable lead conclusion.
 */
export function assessLeadSummary(content: string): {
  ok: boolean;
  summary: string;
  reason?: string;
} {
  const summary = extractLeadSummary(content);
  if (!summary) {
    return {
      ok: false,
      summary,
      reason:
        '非总览新卡须在首个 ## 之前写一句话结论（何时套用、做什么、如何核对），便于 brief 召回',
    };
  }
  if (summary.length < LEAD_SUMMARY_MIN_CHARS) {
    return {
      ok: false,
      summary,
      reason: `首段结论过短（${summary.length} < ${LEAD_SUMMARY_MIN_CHARS} 字）：写清何时套用、做什么`,
    };
  }
  if (summary.length > LEAD_SUMMARY_MAX_CHARS) {
    return {
      ok: false,
      summary,
      reason: `首段结论超过 ${LEAD_SUMMARY_MAX_CHARS} 字：压成一句可检索结论，细节放到后续章节`,
    };
  }
  return { ok: true, summary };
}

/**
 * Whether new writes of this type must include 适用场景 / 适用边界.
 */
export function requiresScenarioSections(type: string): boolean {
  return SCENARIO_INDEX_TYPES.has(type);
}

/**
 * Resolve scenario / boundary / verification, falling back to type headings.
 */
export function extractCanonicalFields(
  content: string,
  type?: string,
): CanonicalCardFields {
  const sections = extractPatternSections(content);
  const summary = extractLeadSummary(content) || undefined;
  const scenario =
    sections.scenario ||
    firstHeadingBody(content, TYPE_SCENARIO_HEADINGS[type ?? ''] ?? []) ||
    undefined;
  const boundary =
    sections.boundary ||
    firstHeadingBody(content, TYPE_BOUNDARY_HEADINGS[type ?? ''] ?? []) ||
    undefined;
  return {
    ...(summary ? { summary } : {}),
    ...(scenario ? { scenario } : {}),
    ...(boundary ? { boundary } : {}),
    ...(sections.verification ? { verification: sections.verification } : {}),
  };
}

/**
 * Validate pattern card body for personal transferable types.
 */
export function assessPatternContract(
  content: string,
  type: string,
): PatternContractResult {
  const sections = extractPatternSections(content);
  const reasons: string[] = [];
  const hints: string[] = [];

  if (!isPatternTransferableType(type)) {
    return { ok: true, reasons, hints, sections };
  }

  if (!SCENARIO_H2.test(content) || !sections.scenario?.trim()) {
    reasons.push(
      '可迁移模式卡须含「## 适用场景」并写清触发条件（便于开发计划时按场景召回）',
    );
  } else if (sections.scenario.trim().length < 12) {
    reasons.push('「## 适用场景」过短：请写清何时套用（症状/触发条件），勿只写仓库名');
  }

  if (!BOUNDARY_H2.test(content) || !sections.boundary?.trim()) {
    reasons.push(
      '可迁移模式卡须含「## 适用边界」：写清何时不能套用（依赖、限流、有序约束等）',
    );
  } else if (sections.boundary.trim().length < 8) {
    reasons.push('「## 适用边界」过短：至少写一条不能硬套的条件');
  }

  if (!VERIFY_H2.test(content) || !sections.verification?.trim()) {
    hints.push(
      '建议补「## 验证方式」（指标/命令/前后对比），方便 outcome 与召回置信',
    );
  }

  return { ok: reasons.length === 0, reasons, hints, sections };
}

const WEAK_VERIFICATION =
  /待补充|确认前补充|以后再补|TODO|TBD|暂无证据|细节可能不完整/;

/**
 * Verification must name a checkable command, metric, or before/after result.
 * Used by new transferable writes; existing cards stay inventory-low instead of complete-veto.
 */
export function isActionableVerification(text: string | undefined): boolean {
  const value = text?.trim() ?? '';
  if (value.length < 12) return false;
  if (WEAK_VERIFICATION.test(value)) return false;
  return /`|命令|测试|单测|指标|对比|kmind |pnpm |git |search |pack /i.test(value);
}

/**
 * Summarize lead/scenario/boundary for metadata (≤160 / ≤500 / ≤1000).
 */
export function patternMetadataFromContent(
  content: string,
  type?: string,
): {
  summary?: string;
  scenario?: string;
  boundary?: string;
} {
  const fields = extractCanonicalFields(content, type);
  const summary = fields.summary?.trim().slice(0, LEAD_SUMMARY_MAX_CHARS);
  const scenario = fields.scenario?.trim().slice(0, 500);
  const boundary = fields.boundary?.trim().slice(0, 1000);
  return {
    ...(summary ? { summary } : {}),
    ...(scenario ? { scenario } : {}),
    ...(boundary ? { boundary } : {}),
  };
}

/**
 * Extra FTS text so scenario/boundary remain searchable even if buried.
 * Metadata and body copies of the same paragraph are indexed once.
 */
export function buildPatternSearchBlob(asset: {
  body: string;
  type?: string;
  metadata?: Record<string, unknown>;
}): string {
  const meta = asset.metadata ?? {};
  const fromBody = extractCanonicalFields(asset.body, asset.type);
  const scenario = pickIndexedText(
    typeof meta.scenario === 'string' ? meta.scenario : '',
    fromBody.scenario ?? '',
  );
  const boundary = pickIndexedText(
    typeof meta.boundary === 'string' ? meta.boundary : '',
    fromBody.boundary ?? '',
  );
  const parts: string[] = [];
  if (scenario) parts.push(`适用场景 ${scenario}`);
  if (boundary) parts.push(`适用边界 ${boundary}`);
  return parts.join('\n');
}

/**
 * Classify a draft for digest: transferable pattern vs one-off project change.
 */
export function classifyExperienceDraft(asset: KnowledgeAsset): {
  kind: 'pattern' | 'one_off' | 'incomplete';
  label: string;
} {
  if (asset.project !== PERSONAL_EXPERIENCE_PROJECT) {
    return { kind: 'one_off', label: '非个人经验' };
  }
  if (!isPatternTransferableType(asset.type)) {
    return { kind: 'one_off', label: '非可迁移类型' };
  }
  const contract = assessPatternContract(asset.body, asset.type);
  if (!contract.ok) {
    return { kind: 'incomplete', label: '可迁移模式但缺场景/边界' };
  }
  const repoBound =
    typeof asset.metadata?.mineRepo === 'string' &&
    /\/[^/]+$/.test(String(asset.metadata.mineRepo)) &&
    !contract.sections.scenario?.includes('多') &&
    /^\[?(feat|fix|chore|docs|refactor|merge)/i.test(asset.title);
  if (repoBound && asset.title.length < 40) {
    return { kind: 'one_off', label: '疑似一次性项目改动（标题偏提交流水）' };
  }
  return { kind: 'pattern', label: '可迁移模式候选' };
}

/** Vault-wide words that appear in many titles and scenarios. */
const PRIOR_GENERIC: ReadonlySet<string> = new Set([
  '知识',
  '经验',
  '卡片',
  '项目',
  '检索',
  '结果',
  '命令',
  '查看',
  '生成',
  '自动',
  '完整',
]);

/**
 * Score boost when query terms hit scenario metadata / 适用场景 section.
 */
export function scenarioMatchBoost(
  query: string,
  asset: KnowledgeAsset,
): number {
  const tokens = matchTokens(query);
  if (tokens.length === 0) return 1;

  const scenario =
    (typeof asset.metadata?.scenario === 'string'
      ? asset.metadata.scenario
      : '') +
    '\n' +
    (extractCanonicalFields(asset.body, asset.type).scenario ?? '');
  const hay = scenario.toLowerCase();
  if (!hay.trim()) return 1;

  const hits = tokens.filter((t) => hay.includes(t));
  if (hits.length === 0) return 1;
  // Common vault words alone must not lift a long scenario over a titled card.
  if (!hits.some((t) => !PRIOR_GENERIC.has(t))) return 1;
  if (hits.length < 2 && hits.length / tokens.length < 0.5) return 1;
  // Personal transferable patterns get a stronger boost on scenario hit.
  const personalPattern =
    asset.project === PERSONAL_EXPERIENCE_PROJECT &&
    isPatternTransferableType(asset.type);
  const base = 1 + Math.min(0.45, hits.length * 0.15);
  return personalPattern ? base * 1.1 : base;
}

/**
 * Boost cards whose title covers the query. Title is a stronger identity signal
 * than a long scenario paragraph that happens to share one common word.
 */
export function titleMatchBoost(query: string, asset: KnowledgeAsset): number {
  const tokens = matchTokens(query);
  if (tokens.length === 0) return 1;
  const hay = asset.title.toLowerCase();
  const hits = tokens.filter((t) => hay.includes(t));
  if (hits.length === 0) return 1;
  const distinctive = hits.filter((t) => !PRIOR_GENERIC.has(t));
  if (distinctive.length === 0) return 1.06;
  const ratio = distinctive.length / tokens.length;
  if (ratio >= 0.34 || distinctive.length >= 2) return 1.45;
  return 1.18;
}

function matchTokens(query: string): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return contentTokens(q).filter((token) => token.length >= 2);
}

function extractH2Body(content: string, heading: string): string {
  const re = new RegExp(
    `##\\s*${escapeRegExp(heading)}\\s*\\n([\\s\\S]*?)(?=\\n##\\s+|$)`,
    'i',
  );
  const m = content.match(re);
  return (m?.[1] ?? '').trim();
}

function firstHeadingBody(content: string, headings: string[]): string {
  for (const heading of headings) {
    const body = extractH2Body(content, heading);
    if (body) return body;
  }
  return '';
}

function pickIndexedText(preferred: string, fallback: string): string {
  const first = preferred.trim();
  if (first) return first;
  return fallback.trim();
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
