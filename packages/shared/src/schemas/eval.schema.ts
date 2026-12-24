import { z } from 'zod';

export const EvalAblationEnum = z.enum([
  'full',
  'no_anchors',
  'no_semantics',
  'no_lessons',
  /** Drop every vector (dense channel off). */
  'no_vectors',
  /** Drop related/links edges (graph channel off). */
  'no_graph',
  /** Drop extracted entities (entity-linking channel off). */
  'no_entities',
]);
export type EvalAblation = z.infer<typeof EvalAblationEnum>;

export const EvalViewEnum = z.enum(['frozen', 'current']);
export type EvalView = z.infer<typeof EvalViewEnum>;

export const EvalCaseSchema = z.object({
  id: z.string().min(1),
  query: z.string().min(1),
  /** 时间切分截止点（ISO datetime）：frozen 视图用 asOf 过滤未来知识 */
  asOf: z.string().datetime(),
  project: z.string().optional(),
  /** 可选类型过滤（空手救援用例可用库中不存在的类型强制 focus=null） */
  type: z.string().min(1).optional(),
  /** 理想焦点卡 id（命中任一即 focusHit）；空手救援用例可为空（断言 nextActions） */
  expectedFocusIds: z.array(z.string().min(1)).default([]),
  /** 额外相关卡（与 expectedFocusIds 合并后计算 recall@5 / MRR / nDCG@5） */
  relevantIds: z.array(z.string().min(1)).default([]),
  /** 期望 pack facets 覆盖的知识类型（facetCoverage = 命中比例） */
  expectedFacets: z.array(z.string().min(1)).default([]),
  /** 期望被引用的代码锚点："file" 或 "file#symbol" */
  expectedAnchors: z.array(z.string().min(1)).default([]),
  tags: z.array(z.string()).default([]),
  notes: z.string().optional(),
});
export type EvalCase = z.infer<typeof EvalCaseSchema>;

export const EvalSuiteSchema = z.object({
  version: z.literal('1'),
  name: z.string().min(1),
  description: z.string().optional(),
  /** Optional regression gate consumed by `kmind eval run` (non-zero exit). */
  thresholds: z
    .object({
      focusHitRate: z.number().min(0).max(1).optional(),
      maxAvgPackChars: z.number().positive().optional(),
      emptyWithGuidanceRate: z.number().min(0).max(1).optional(),
      recallAt5: z.number().min(0).max(1).optional(),
      mrr: z.number().min(0).max(1).optional(),
      ndcgAt5: z.number().min(0).max(1).optional(),
      facetCoverage: z.number().min(0).max(1).optional(),
    })
    .optional(),
  cases: z.array(EvalCaseSchema).min(1),
});
export type EvalSuite = z.infer<typeof EvalSuiteSchema>;

export const EvalCaseResultSchema = z.object({
  caseId: z.string(),
  ablation: EvalAblationEnum,
  view: EvalViewEnum,
  focusHit: z.boolean(),
  alternativesHit: z.boolean(),
  anchorHit: z.boolean(),
  empty: z.boolean(),
  /** Empty hand still carried rescue guidance (nextActions) — P0-4 metric. */
  hasGuidance: z.boolean().default(true),
  staleCitation: z.boolean(),
  futureLeak: z.boolean(),
  packChars: z.number().int().nonnegative(),
  latencyMs: z.number().nonnegative(),
  focusId: z.string().nullable(),
  hints: z.array(z.string()).default([]),
  /** 1-based rank of the first relevant card in the pack ranking; null = miss / unranked case. */
  firstRelevantRank: z.number().int().positive().nullable().default(null),
  recallAt5: z.number().min(0).max(1).default(0),
  reciprocalRank: z.number().min(0).max(1).default(0),
  ndcgAt5: z.number().min(0).max(1).default(0),
  /** Share of expectedFacets present in pack facets (1 when none expected). */
  facetCoverage: z.number().min(0).max(1).default(1),
  /** Case had relevant ids, so ranking metrics apply. */
  ranked: z.boolean().default(false),
});
export type EvalCaseResult = z.infer<typeof EvalCaseResultSchema>;

export const EvalSummarySchema = z.object({
  ablation: EvalAblationEnum,
  view: EvalViewEnum,
  cases: z.number().int().positive(),
  focusHitRate: z.number().min(0).max(1),
  alternativesHitRate: z.number().min(0).max(1),
  anchorHitRate: z.number().min(0).max(1),
  emptyRate: z.number().min(0).max(1),
  /** Share of empty-hand packs that returned non-empty nextActions (1 = all). */
  emptyWithGuidanceRate: z.number().min(0).max(1),
  staleCitationRate: z.number().min(0).max(1),
  futureLeakCount: z.number().int().nonnegative(),
  avgPackChars: z.number().nonnegative(),
  avgLatencyMs: z.number().nonnegative(),
  /** Averages over ranked cases only (cases with relevant ids). */
  recallAt5: z.number().min(0).max(1).default(0),
  mrr: z.number().min(0).max(1).default(0),
  ndcgAt5: z.number().min(0).max(1).default(0),
  facetCoverage: z.number().min(0).max(1).default(1),
  rankedCases: z.number().int().nonnegative().default(0),
  p95LatencyMs: z.number().nonnegative().default(0),
});
export type EvalSummary = z.infer<typeof EvalSummarySchema>;

export const EvalReportSchema = z.object({
  version: z.literal('1'),
  suite: z.string(),
  generatedAt: z.string().datetime(),
  summaries: z.array(EvalSummarySchema),
  results: z.array(EvalCaseResultSchema),
});
export type EvalReport = z.infer<typeof EvalReportSchema>;

export const EVAL_VERSION = '1' as const;
