import type { FreshnessJudge } from '@kmind/freshness-judge';
import type { SearchResult } from '../query/types.js';
import type { SqliteStore } from '../storage/sqlite-store.js';
import { isCurrentView, isVisibleAt, parseAsOf } from './freshness.js';

/** Options for the post-fusion freshness filter. */
export interface ApplyReadFreshnessOptions {
  now?: Date;
  asOf?: string;
  includeStale?: boolean;
  /** Caller passed an explicit status filter. */
  explicitStatus?: boolean;
  filterStale?: boolean;
  judge?: FreshnessJudge | null;
  modelConfidence?: number;
}

/**
 * Drop stale hits, then optionally downrank an older current card when the
 * judge says a newer hit supersedes it. Exact-id lookups should not call this.
 */
export async function applyReadFreshness(
  store: SqliteStore,
  results: SearchResult[],
  options: ApplyReadFreshnessOptions = {},
): Promise<SearchResult[]> {
  const now = options.now ?? new Date();
  const asOf = options.asOf ? parseAsOf(options.asOf) : undefined;
  const filterStale = options.filterStale !== false;
  let next = results;
  if (asOf || (filterStale && !options.includeStale && !options.explicitStatus)) {
    const superseded = await store.listSupersededIds(
      results.map((r) => r.asset.id),
      asOf,
    );
    next = results.filter((r) =>
      asOf
        ? isVisibleAt(r.asset, asOf, superseded)
        : isCurrentView(r.asset, now, superseded),
    );
  }
  if (!asOf && options.judge) {
    next = downrankCurrentPairs(
      next,
      options.judge,
      options.modelConfidence ?? 0.75,
    );
  }
  return next;
}

/**
 * Multiply an older card's score by `1 - confidence` when a newer card supersedes it.
 */
export function downrankCurrentPairs(
  results: SearchResult[],
  judge: FreshnessJudge,
  minConfidence: number,
): SearchResult[] {
  const next = results.map((r) => ({ ...r }));
  for (const newer of next) {
    for (const older of next) {
      if (newer.asset.id === older.asset.id) continue;
      const newerTs = Date.parse(newer.asset.timestamp);
      const olderTs = Date.parse(older.asset.timestamp);
      if (!Number.isFinite(newerTs) || !Number.isFinite(olderTs)) continue;
      if (newerTs <= olderTs) continue;
      const pred = judge.score({
        newTitle: newer.asset.title,
        newBody: decisionText(newer.asset),
        newProject: newer.asset.project,
        newType: newer.asset.type,
        newTimestamp: newer.asset.timestamp,
        candidateTitle: older.asset.title,
        candidateBody: decisionText(older.asset),
        candidateProject: older.asset.project,
        candidateType: older.asset.type,
        candidateTimestamp: older.asset.timestamp,
      });
      if (pred.label === 'supersedes' && pred.confidence >= minConfidence) {
        older.score *= 1 - pred.confidence;
      }
    }
  }
  next.sort((a, b) => b.score - a.score);
  return next;
}

function decisionText(asset: SearchResult['asset']): string {
  const decision = asset.context?.decision?.trim();
  if (decision) return decision.slice(0, 500);
  return asset.body.slice(0, 500);
}
