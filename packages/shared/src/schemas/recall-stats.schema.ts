import { z } from 'zod';

export const RecallStatsStatusEnum = z.enum(['ok', 'empty', 'partial']);
export type RecallStatsStatus = z.infer<typeof RecallStatsStatusEnum>;

export const RecallStatsTotalsSchema = z.object({
  queries: z.number().int().nonnegative(),
  search: z.number().int().nonnegative(),
  pack: z.number().int().nonnegative(),
  empty: z.number().int().nonnegative(),
  cacheHits: z.number().int().nonnegative(),
});
export type RecallStatsTotals = z.infer<typeof RecallStatsTotalsSchema>;

export const RecallStatsFocusCountSchema = z.object({
  id: z.string().min(1),
  count: z.number().int().positive(),
});
export type RecallStatsFocusCount = z.infer<typeof RecallStatsFocusCountSchema>;

export const RecallStatsQueryCountSchema = z.object({
  query: z.string().min(1),
  count: z.number().int().positive(),
});
export type RecallStatsQueryCount = z.infer<typeof RecallStatsQueryCountSchema>;

/**
 * Local recall observability from audit/search-queries JSONL (ADR-002 M6).
 * Never leaves the vault; not a cloud metric.
 */
export const RecallStatsReportSchema = z.object({
  version: z.literal('1'),
  status: RecallStatsStatusEnum,
  windowHours: z.number().int().positive(),
  project: z.string().optional(),
  totals: RecallStatsTotalsSchema,
  emptyRate: z.number().min(0).max(1),
  /**
   * Share of logged queries that are repeats of an earlier (project,kind,query)
   * in the window — the direct evidence for session dedup savings (P1-6).
   */
  duplicateQueryRate: z.number().min(0).max(1).optional(),
  /** Most frequent empty-hand queries (knowledge gaps → evolution input). */
  topEmptyQueries: z.array(RecallStatsQueryCountSchema).max(10).default([]),
  bySource: z.record(z.string(), z.number().int().nonnegative()),
  topFocusIds: z.array(RecallStatsFocusCountSchema).max(10),
  /** Fraction of logged queries with personalHitCount > 0 (dual-vault). */
  personalHitRate: z.number().min(0).max(1).optional(),
  /** Number of recall feedback entries in the window. */
  feedbackCount: z.number().int().nonnegative().default(0),
  /** Fraction of feedback entries where applied === true (absent when no feedback). */
  appliedRate: z.number().min(0).max(1).optional(),
  /** Focus ids marked useful but never applied (pending landing). */
  unappliedFocusIds: z.array(z.string().min(1)).max(20).default([]),
  /** Failure-attribution cause counts in the window (absent when none). */
  causeBreakdown: z
    .record(z.string(), z.number().int().nonnegative())
    .optional(),
  generatedAt: z.string().datetime(),
});
export type RecallStatsReport = z.infer<typeof RecallStatsReportSchema>;

export const RECALL_STATS_VERSION = '1' as const;
