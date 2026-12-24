import { z } from 'zod';
import { RecallCauseEnum } from './recall-feedback.schema.js';

export const EvolutionTodoSourceEnum = z.enum([
  'health',
  'coverage',
  'bootstrap',
  'feedback',
  /** Dead code anchors discovered by coverage/pack (P1-5 repair queue). */
  'anchor',
  /** Content completeness / usefulness gaps (diagnosis only). */
  'content',
]);
export type EvolutionTodoSource = z.infer<typeof EvolutionTodoSourceEnum>;

export const EvolutionTodoStatusEnum = z.enum(['open', 'done', 'dismissed']);
export type EvolutionTodoStatus = z.infer<typeof EvolutionTodoStatusEnum>;

export const EvolutionTodoSchema = z.object({
  /** Stable id: source:code:assetOrProject */
  id: z.string().min(1),
  source: EvolutionTodoSourceEnum,
  severity: z.enum(['high', 'medium', 'low']),
  project: z.string().optional(),
  assetId: z.string().optional(),
  code: z.string().min(1),
  /** Failure-attribution cause when source=feedback. */
  cause: RecallCauseEnum.optional(),
  message: z.string().min(1),
  /** Suggested next step for Agents / humans (not auto-executed). */
  nextAction: z.string().optional(),
  /** ADR-004 DigTask id when source=bootstrap. */
  digTaskId: z.string().optional(),
  /** DigGroup label when source=bootstrap. */
  groupLabel: z.string().optional(),
  /** Read-only rewrite instructions when source=content. */
  rewritePacket: z
    .object({
      kind: z.string().min(1),
      assetId: z.string().optional(),
      missing: z.array(z.string()),
      suggestedLinks: z.array(
        z.object({ id: z.string(), relation: z.string() }),
      ),
      evidenceRule: z.string(),
      nextAction: z.string(),
    })
    .optional(),
  status: EvolutionTodoStatusEnum.default('open'),
  updatedAt: z.string().datetime(),
});
export type EvolutionTodo = z.infer<typeof EvolutionTodoSchema>;

/**
 * Persisted evolution / coverage+lint todo queue (ADR-002).
 * Diagnosis only — never auto-captures.
 */
export const EvolutionQueueSchema = z.object({
  version: z.literal('1'),
  scannedAt: z.string().datetime(),
  items: z.array(EvolutionTodoSchema).default([]),
  summary: z.object({
    open: z.number().int().nonnegative(),
    high: z.number().int().nonnegative(),
    medium: z.number().int().nonnegative(),
    low: z.number().int().nonnegative(),
    projects: z.number().int().nonnegative(),
  }),
});
export type EvolutionQueue = z.infer<typeof EvolutionQueueSchema>;

export const EVOLUTION_QUEUE_VERSION = '1' as const;
