import { z } from 'zod';
import {
  ApplicabilitySchema,
  CodeAnchorSchema,
  KnowledgeTypeIdSchema,
} from './knowledge-asset.schema.js';

/** A `## ` section of a card that matched the query (section-level recall). */
export const PackMatchedSectionSchema = z.object({
  heading: z.string(),
  excerpt: z.string(),
});
export type PackMatchedSection = z.infer<typeof PackMatchedSectionSchema>;

/** Compact asset projection for Agent context (not a full KnowledgeAsset dump). */
export const PackAssetBriefSchema = z.object({
  id: z.string(),
  title: z.string(),
  type: KnowledgeTypeIdSchema,
  project: z.string(),
  status: z.string().optional(),
  confidence: z.number().optional(),
  /** Truncated body for prompt packing. */
  bodyExcerpt: z.string(),
  /** First-section summary (before first `##`), capped 160 chars. */
  summary: z.string().optional(),
  /** Scenario text from metadata or 适用场景 / type-equivalent heading. */
  scenario: z.string().optional(),
  /** Boundary text from metadata or 适用边界 / type-equivalent heading. */
  boundary: z.string().optional(),
  /** Verification text from ## 验证方式 when present. */
  verification: z.string().optional(),
  /** Structured applicability premises (metadata.applicability). */
  applicability: ApplicabilitySchema.optional(),
  /** Deprecated / expired / superseded ids cited by this brief. */
  citesStale: z.array(z.string()).optional(),
  /** Sections that matched the query, best first. */
  matchedSections: z.array(PackMatchedSectionSchema).optional(),
  tags: z.array(z.string()).default([]),
  links: z
    .array(
      z.object({
        id: z.string(),
        relation: z.string(),
      }),
    )
    .default([]),
  related: z.array(z.string()).default([]),
  /** Dual-vault recall: which vault owns this brief. */
  vault: z.enum(['project', 'personal']).optional(),
});
export type PackAssetBrief = z.infer<typeof PackAssetBriefSchema>;

export const PackSearchHitSchema = z.object({
  id: z.string(),
  title: z.string(),
  type: KnowledgeTypeIdSchema,
  score: z.number(),
  matchedBy: z.array(z.string()),
  vault: z.enum(['project', 'personal']).optional(),
  summary: z.string().optional(),
});
export type PackSearchHit = z.infer<typeof PackSearchHitSchema>;

/** One facet item: a hit plus just enough content to act on without a 2nd call. */
export const PackFacetItemSchema = PackSearchHitSchema.extend({
  summary: z.string().optional(),
  matchedSections: z.array(PackMatchedSectionSchema).optional(),
  /** Why this card entered the pack beyond text match (entity/anchor/graph). */
  reason: z.string().optional(),
});
export type PackFacetItem = z.infer<typeof PackFacetItemSchema>;

/**
 * Multi-facet recall: one bucket per knowledge type the scenario needs
 * (pitfalls, decisions, procedures, …) so one pack covers the task.
 */
export const PackFacetSchema = z.object({
  type: KnowledgeTypeIdSchema,
  items: z.array(PackFacetItemSchema),
});
export type PackFacet = z.infer<typeof PackFacetSchema>;

export const PackNeighborNodeSchema = z.object({
  id: z.string(),
  title: z.string(),
  type: KnowledgeTypeIdSchema,
  hop: z.number().int().nonnegative(),
  project: z.string(),
  hasCodeAnchors: z.boolean(),
});
export type PackNeighborNode = z.infer<typeof PackNeighborNodeSchema>;

export const PackNeighborLinkSchema = z.object({
  source: z.string(),
  target: z.string(),
  relationType: z.string(),
});
export type PackNeighborLink = z.infer<typeof PackNeighborLinkSchema>;

export const PackProblemStatusSchema = z.object({
  problemId: z.string(),
  title: z.string(),
  status: z.enum(['open', 'addressed', 'verified', 'not_a_problem']),
  summary: z.string(),
  solutions: z.array(z.object({ id: z.string(), title: z.string(), type: z.string() })),
  outcomes: z.array(z.object({ id: z.string(), title: z.string(), type: z.string() })),
});
export type PackProblemStatus = z.infer<typeof PackProblemStatusSchema>;

/** ADR-003: live structure + co-citing knowledge (not persisted on the asset). */
export const PackAnchorImpactSchema = z.object({
  file: z.string(),
  symbol: z.string().optional(),
  symbolFound: z.boolean().optional(),
  codegraphAvailable: z.boolean(),
  callers: z
    .array(
      z.object({
        name: z.string(),
        filePath: z.string(),
        kind: z.string().optional(),
        startLine: z.number().int().positive().optional(),
      }),
    )
    .default([]),
  /** Same-project knowledge cards citing the same file|symbol (capped). */
  coCiting: z
    .array(
      z.object({
        id: z.string(),
        title: z.string(),
        type: KnowledgeTypeIdSchema,
      }),
    )
    .default([]),
});
export type PackAnchorImpact = z.infer<typeof PackAnchorImpactSchema>;

/** Sections that may be trimmed to fit the disclosure budget (fixed priority order). */
export const PackBudgetSectionEnum = z.enum([
  'anchorImpact',
  'neighborhood',
  'related',
  'facets',
  'alternatives',
  'focus',
  'problemStatus',
]);
export type PackBudgetSection = z.infer<typeof PackBudgetSectionEnum>;

export const PackBudgetStopReasonEnum = z.enum([
  'within_budget',
  'budget_exhausted',
  'focus_over_budget',
]);
export type PackBudgetStopReason = z.infer<typeof PackBudgetStopReasonEnum>;

/** Disclosure budget telemetry (optional additive contract field). */
export const PackBudgetSchema = z.object({
  maxChars: z.number().int().positive(),
  /** JSON.stringify(pack without budget).length */
  usedChars: z.number().int().nonnegative(),
  truncated: z.boolean(),
  truncatedSections: z.array(PackBudgetSectionEnum).default([]),
  stopReason: PackBudgetStopReasonEnum,
});
export type PackBudget = z.infer<typeof PackBudgetSchema>;

/**
 * Rescue guidance returned when a pack finds no focus card (P0-4):
 * empty-handed must teach the Agent what to try next, not just "no results".
 */
export const PackNextActionSchema = z.object({
  kind: z.enum([
    'broaden',
    'scope_personal',
    'feature_tree_gap',
    'capture_opportunity',
  ]),
  detail: z.string().min(1),
});
export type PackNextAction = z.infer<typeof PackNextActionSchema>;

/**
 * Structured recall pack for Agents (ADR-002).
 * Versioned contract — bump `version` when breaking fields change.
 */
export const ContextPackSchema = z.object({
  version: z.literal('1'),
  /** Progressive disclosure tier (default standard). */
  detail: z.enum(['brief', 'standard', 'full']).optional(),
  /** Disclosure budget telemetry (M5; optional additive field). */
  budget: PackBudgetSchema.optional(),
  /** Executable follow-up commands (e.g. expand to full detail). */
  nextQueries: z.array(z.string()).optional(),
  /** Rescue guidance when focus is null (P0-4; optional additive field). */
  nextActions: z.array(PackNextActionSchema).optional(),
  /** Stable visible-content hash for session-level dedup (P1-5). */
  fingerprint: z.string().optional(),
  /** FEATURE_TREE dig row of the focus card, ≤500 chars (P1-7). */
  featureTreeDigest: z.string().max(500).optional(),
  /** Echo of the request query (when resolved via search). */
  query: z.string().optional(),
  /** Routed scenario (troubleshoot / howto / requirement / …) driving facets. */
  intent: z.string().optional(),
  /** Code context that seeded the pack (files / symbols / diff paths). */
  codeContext: z
    .object({
      files: z.array(z.string()).default([]),
      symbols: z.array(z.string()).default([]),
    })
    .optional(),
  /** Primary focus asset; null when nothing matched. */
  focus: PackAssetBriefSchema.nullable(),
  /** Other hybrid hits (excluding focus). */
  alternatives: z.array(PackSearchHitSchema).default([]),
  /** Per-type buckets for the routed scenario (omitted when empty). */
  facets: z.array(PackFacetSchema).optional(),
  /** Ego neighborhood around focus. */
  neighborhood: z
    .object({
      depth: z.number().int().positive(),
      truncated: z.boolean(),
      nodes: z.array(PackNeighborNodeSchema),
      links: z.array(PackNeighborLinkSchema),
    })
    .nullable(),
  /** Code anchors on the focus card. */
  codeAnchors: z.array(CodeAnchorSchema).default([]),
  /**
   * ADR-003: callers (Codegraph) + co-citing cards — ephemeral, not vault truth.
   */
  anchorImpact: z.array(PackAnchorImpactSchema).default([]),
  /** Present when focus.type === problem (or requested id is a problem). */
  problemStatus: PackProblemStatusSchema.nullable().default(null),
  /** Soft related assets (brief), depth 1. */
  related: z.array(PackAssetBriefSchema).default([]),
  /** Machine hints for Agents (not LLM prose answers). */
  hints: z.array(z.string()).default([]),
  /**
   * How this pack selected and organized hits. Optional additive field;
   * `version` stays `'1'`.
   */
  trace: z
    .object({
      mode: z.enum(['id', 'query', 'empty']),
      focusMatchedBy: z.array(z.string()).optional(),
      channels: z.record(z.number()).optional(),
    })
    .optional(),
});
export type ContextPack = z.infer<typeof ContextPackSchema>;

export const CONTEXT_PACK_VERSION = '1' as const;
