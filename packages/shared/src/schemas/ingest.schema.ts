import { z } from 'zod';
import { PlatformSessionFormatEnum } from './platform.schema.js';

export const IngestPolicyEnum = z.enum(['off', 'draft', 'auto']);
export type IngestPolicy = z.infer<typeof IngestPolicyEnum>;

export const IngestWatermarkSchema = z.object({
  platform: z.string().min(1),
  sessionId: z.string().min(1),
  rawPath: z.string().min(1),
  size: z.number().int().nonnegative(),
  mtime: z.string().datetime(),
  lastMessageIdx: z.number().int().nonnegative(),
  updatedAt: z.string().datetime(),
});
export type IngestWatermark = z.infer<typeof IngestWatermarkSchema>;

/**
 * Vault-local ingest cursor file: `audit/ingest-state.json` (never git-tracked).
 */
export const IngestStateSchema = z.object({
  version: z.literal('1'),
  /** Key = `${platform}::${sessionId}` */
  watermarks: z.record(IngestWatermarkSchema).default({}),
  lastRunAt: z.string().datetime().optional(),
});
export type IngestState = z.infer<typeof IngestStateSchema>;

export const IngestSourceSchema = z.object({
  platform: z.string().min(1),
  glob: z.string().min(1),
  format: PlatformSessionFormatEnum.or(z.string().min(1)),
});
export type IngestSource = z.infer<typeof IngestSourceSchema>;

export function ingestWatermarkKey(platform: string, sessionId: string): string {
  return `${platform}::${sessionId}`;
}
