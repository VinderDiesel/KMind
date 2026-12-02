import { z } from 'zod';
import { KMindError, type KnowledgeAsset } from '@kmind/shared';

const AsOfSchema = z
  .string()
  .trim()
  .max(40)
  .regex(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/,
  );

/**
 * Parse an as-of instant. Rejects anything that is not an ISO datetime.
 */
export function parseAsOf(input: string): Date {
  const parsed = AsOfSchema.safeParse(input);
  if (!parsed.success) {
    throw new KMindError('asOf 必须是 ISO datetime', {
      category: 'CONFIG_ERROR',
      severity: 'medium',
      retryable: true,
      suggestion: '例如 2026-12-02T00:00:00.000Z',
    });
  }
  const ms = Date.parse(parsed.data);
  if (!Number.isFinite(ms)) {
    throw new KMindError('asOf 必须是 ISO datetime', {
      category: 'CONFIG_ERROR',
      severity: 'medium',
      retryable: true,
      suggestion: '例如 2026-12-02T00:00:00.000Z',
    });
  }
  return new Date(ms);
}

/**
 * Current-view predicate before supersede edges are applied.
 * Deprecated cards and cards whose expiresAt is at or before `now` are stale.
 */
export function isCurrent(asset: KnowledgeAsset, now: Date = new Date()): boolean {
  if (asset.status === 'deprecated') return false;
  if (asset.expiresAt) {
    const exp = Date.parse(asset.expiresAt);
    if (Number.isFinite(exp) && exp <= now.getTime()) return false;
  }
  return true;
}

/**
 * Read `metadata.retiredAt` when it is an ISO string.
 */
export function retiredAtOf(asset: KnowledgeAsset): string | null {
  const value = asset.metadata?.retiredAt;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Whether the card was the believed answer at time `t`.
 * `supersededIds` must already be limited to superseders with timestamp <= t.
 */
export function isVisibleAt(
  asset: KnowledgeAsset,
  t: Date,
  supersededIds: ReadonlySet<string>,
): boolean {
  const ts = Date.parse(asset.timestamp);
  if (!Number.isFinite(ts) || ts > t.getTime()) return false;
  if (supersededIds.has(asset.id)) return false;
  if (asset.expiresAt) {
    const exp = Date.parse(asset.expiresAt);
    if (Number.isFinite(exp) && exp <= t.getTime()) return false;
  }
  const retired = retiredAtOf(asset);
  if (retired) {
    const at = Date.parse(retired);
    if (Number.isFinite(at) && at <= t.getTime()) return false;
  }
  return true;
}

/**
 * Current view: not deprecated, not expired, and not the target of a supersedes edge.
 */
export function isCurrentView(
  asset: KnowledgeAsset,
  now: Date,
  supersededIds: ReadonlySet<string>,
): boolean {
  return isCurrent(asset, now) && !supersededIds.has(asset.id);
}
