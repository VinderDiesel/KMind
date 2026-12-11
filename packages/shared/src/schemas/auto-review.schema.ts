import { z } from 'zod';

/**
 * Shared auto-review policy for mine (personal) and bootstrap (project) writes.
 * Disabled until a wizard explicitly defines rubric + definedAt.
 */
export const AutoReviewPolicySchema = z
  .object({
    enabled: z.boolean().default(false),
    /** Set only when the wizard (or an explicit save) defines the job. */
    definedAt: z.string().datetime().optional(),
    /**
     * Review standard fed to the LLM judge.
     * Wizards default to `DEFAULT_AUTO_REVIEW_RUBRIC` on empty Enter.
     */
    rubric: z.string().max(4000).default(''),
    minConfidence: z.number().min(0).max(1).default(0.7),
    requireQualityGate: z.boolean().default(true),
    /** Rule-fallback cards may promote only when this is true. */
    allowRuleFallback: z.boolean().default(false),
    /** Second-pass LLM judge using `rubric`. No LLM → do not promote. */
    llmReview: z.boolean().default(true),
    promoteTo: z.enum(['reviewed', 'published']).default('reviewed'),
  })
  .default({});

export type AutoReviewPolicy = z.infer<typeof AutoReviewPolicySchema>;
