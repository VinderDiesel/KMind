import { z } from 'zod';

/** Failure-attribution triage cause for recall feedback. */
export const RecallCauseEnum = z.enum([
  'missing_content',
  'wrong_mapping',
  'retrieval',
  'not_applied',
  'schema',
]);
export type RecallCause = z.infer<typeof RecallCauseEnum>;

/**
 * Local usefulness signal for pack/search (audit only — never mutates knowledge).
 */
export const RecallFeedbackEntrySchema = z.object({
  version: z.literal('1'),
  useful: z.boolean(),
  focusId: z.string().optional(),
  query: z.string().optional(),
  note: z.string().optional(),
  source: z.string().optional(),
  /** Failure-attribution cause when useful=false (M5). */
  cause: RecallCauseEnum.optional(),
  /** Optional project scope for attribution grouping (M5). */
  project: z.string().optional(),
  /** Whether the recalled knowledge actually changed a decision or output. */
  applied: z.boolean().optional(),
  changedFiles: z.array(z.string()).optional(),
  changedDecision: z.string().optional(),
  timestamp: z.string().datetime(),
});
export type RecallFeedbackEntry = z.infer<typeof RecallFeedbackEntrySchema>;

export const RECALL_FEEDBACK_VERSION = '1' as const;
export const RECALL_FEEDBACK_DIRNAME = 'recall-feedback';
