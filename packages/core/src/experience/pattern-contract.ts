import {
  PERSONAL_EXPERIENCE_PROJECT,
  type KnowledgeAsset,
  type KnowledgeType,
} from '@kmind/shared';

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

/**
 * Score boost when query terms hit scenario metadata / 适用场景 section.
 */
export function scenarioMatchBoost(
  query: string,
  asset: KnowledgeAsset,
): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const tokens = q
    .split(/[\s,，、/|]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  if (tokens.length === 0) return 1;

  const scenario =
    (typeof asset.metadata?.scenario === 'string'
      ? asset.metadata.scenario
      : '') +
    '\n' +
    (extractPatternSections(asset.body).scenario ?? '');
  const hay = scenario.toLowerCase();
  if (!hay.trim()) return 1;

  let hits = 0;
  for (const t of tokens) {
    if (hay.includes(t)) hits += 1;
  }
  if (hits === 0) return 1;
  // Personal transferable patterns get a stronger boost on scenario hit.
  const personalPattern =
    asset.project === PERSONAL_EXPERIENCE_PROJECT &&
    isPatternTransferableType(asset.type);
  const base = 1 + Math.min(0.55, hits * 0.18);
  return personalPattern ? base * 1.15 : base;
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
