import type { SessionRecord } from '@kmind/shared';
import { redactSecrets } from './redact.js';

export interface FilterOptions {
  minMessages: number;
  /** Sessions with more redaction hits than this are skipped (secret-heavy). */
  maxRedactionHits?: number;
}

export interface FilterResult {
  skip: boolean;
  reason?: string;
  redactionHits: number;
}

/**
 * Evaluate whether a parsed session is worth ingesting.
 * Skips: fewer than minMessages messages; no user message (pure command
 * output / machine noise); too many secret redaction hits (e.g. .env dumps).
 */
export function evaluateSessionFilters(
  record: SessionRecord,
  options: FilterOptions,
): FilterResult {
  if (record.messages.length < options.minMessages) {
    return {
      skip: true,
      reason: `minMessages: ${record.messages.length} < ${options.minMessages}`,
      redactionHits: 0,
    };
  }

  const hasUser = record.messages.some((m) => m.role === 'user');
  if (!hasUser) {
    return {
      skip: true,
      reason: 'no user message (pure command output)',
      redactionHits: 0,
    };
  }

  let redactionHits = 0;
  for (const m of record.messages) {
    const { counts } = redactSecrets(m.content);
    redactionHits += Object.values(counts).reduce(
      (sum, n) => sum + (n ?? 0),
      0,
    );
  }
  if (
    options.maxRedactionHits !== undefined &&
    redactionHits >= options.maxRedactionHits
  ) {
    return {
      skip: true,
      reason: `secret-heavy: ${redactionHits} redaction hits >= ${options.maxRedactionHits}`,
      redactionHits,
    };
  }
  return { skip: false, redactionHits };
}
