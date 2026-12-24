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

export interface PatternSections {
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
 * Summarize scenario/boundary for metadata (≤500 / ≤1000 per schema).
 */
export function patternMetadataFromContent(content: string): {
  scenario?: string;
  boundary?: string;
} {
  const sections = extractPatternSections(content);
  const scenario = sections.scenario?.trim().slice(0, 500);
  const boundary = sections.boundary?.trim().slice(0, 1000);
  return {
    ...(scenario ? { scenario } : {}),
    ...(boundary ? { boundary } : {}),
  };
}

/**
 * Extra FTS text so scenario/boundary remain searchable even if buried.
 */
export function buildPatternSearchBlob(asset: {
  body: string;
  metadata?: Record<string, unknown>;
}): string {
  const meta = asset.metadata ?? {};
  const parts: string[] = [];
  if (typeof meta.scenario === 'string' && meta.scenario.trim()) {
    parts.push(`适用场景 ${meta.scenario.trim()}`);
  }
  if (typeof meta.boundary === 'string' && meta.boundary.trim()) {
    parts.push(`适用边界 ${meta.boundary.trim()}`);
  }
  const fromBody = extractPatternSections(asset.body);
  if (fromBody.scenario) parts.push(`适用场景 ${fromBody.scenario}`);
  if (fromBody.boundary) parts.push(`适用边界 ${fromBody.boundary}`);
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
    (extractPatternSections(asset.body).scenario ?? '');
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

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
