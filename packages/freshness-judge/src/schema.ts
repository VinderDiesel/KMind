import { z } from 'zod';
import { FEATURE_DIM } from './features.js';

/** Label order is part of the weight contract. */
export const JUDGE_LABELS = ['unrelated', 'duplicate', 'supersedes'] as const;
export type JudgeLabel = (typeof JUDGE_LABELS)[number];

const LabelTuple = z.tuple([
  z.literal('unrelated'),
  z.literal('duplicate'),
  z.literal('supersedes'),
]);

/**
 * On-disk manifest next to `weights.json`.
 */
export const ManifestSchema = z.object({
  version: z.literal(1),
  inputDim: z.number().int().positive(),
  hiddenDim: z.number().int().positive().max(256),
  labels: LabelTuple,
  featureVersion: z.literal(1),
});
export type JudgeManifest = z.infer<typeof ManifestSchema>;

/**
 * Single hidden-layer MLP weights. Arrays are row-major.
 */
export const WeightsSchema = z
  .object({
    version: z.literal(1),
    inputDim: z.number().int().positive(),
    hiddenDim: z.number().int().positive().max(256),
    labels: LabelTuple,
    w1: z.array(z.number().finite()).max(100_000),
    b1: z.array(z.number().finite()).max(256),
    w2: z.array(z.number().finite()).max(10_000),
    b2: z.array(z.number().finite()).max(8),
  })
  .superRefine((weights, ctx) => {
    if (weights.inputDim !== FEATURE_DIM) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `inputDim must be ${FEATURE_DIM}`,
        path: ['inputDim'],
      });
    }
    if (weights.w1.length !== weights.hiddenDim * weights.inputDim) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'w1 length must be hiddenDim * inputDim',
        path: ['w1'],
      });
    }
    if (weights.b1.length !== weights.hiddenDim) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'b1 length must be hiddenDim',
        path: ['b1'],
      });
    }
    if (weights.w2.length !== 3 * weights.hiddenDim) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'w2 length must be 3 * hiddenDim',
        path: ['w2'],
      });
    }
    if (weights.b2.length !== 3) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'b2 length must be 3',
        path: ['b2'],
      });
    }
  });
export type JudgeWeights = z.infer<typeof WeightsSchema>;
