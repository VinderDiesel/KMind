import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { KnowledgeAsset } from '@kmind/shared';
import { loadRecentRecallFeedback } from '../observability/recall-feedback.js';
import { contentTokens } from '../text/segment.js';
import type { CardPrior, ChannelWeights } from './retrieve.js';

export const RANKER_FILENAME = 'ranker.json';
export const SYNONYMS_FILENAME = 'synonyms.json';

const RankerFileSchema = z.object({
  version: z.literal('1'),
  weights: z
    .object({
      fulltext: z.number().min(0).max(3),
      semantic: z.number().min(0).max(3),
      graph: z.number().min(0).max(3),
      entity: z.number().min(0).max(3),
      anchor: z.number().min(0).max(3),
    })
    .partial(),
  trainedAt: z.string(),
  heldOutMrr: z.number(),
  baselineMrr: z.number(),
});
export type RankerFile = z.infer<typeof RankerFileSchema>;

const SynonymFileSchema = z.object({
  version: z.literal('1'),
  /** token → expansion terms */
  map: z.record(z.array(z.string().min(1)).max(6)),
});

/** Per-card applied/useful counts. */
export interface CardFeedback {
  applied: number;
  useful: number;
  rejected: number;
}

/**
 * Card prior from recall feedback. Needs at least 2 signals. Applied cards
 * rise (cap 1.2); cards recalled but never applied fall (floor 0.85).
 */
export function feedbackPrior(stats: Map<string, CardFeedback>): CardPrior {
  return (asset: KnowledgeAsset) => {
    const s = stats.get(asset.id);
    if (!s) return 1;
    const signals = s.applied + s.useful + s.rejected;
    if (signals < 2) return 1;
    if (s.applied > 0) return Math.min(1.2, 1 + 0.05 * s.applied);
    if (s.rejected > s.useful) return 0.85;
    return 1;
  };
}

/** Load feedback for the last `windowHours` into per-card counts. */
export async function loadCardFeedback(
  auditDir: string,
  windowHours = 24 * 90,
): Promise<Map<string, CardFeedback>> {
  const entries = await loadRecentRecallFeedback(auditDir, { windowHours });
  const map = new Map<string, CardFeedback>();
  for (const e of entries) {
    const id = e.focusId?.trim();
    if (!id) continue;
    const cur = map.get(id) ?? { applied: 0, useful: 0, rejected: 0 };
    if (e.applied === true) cur.applied += 1;
    else if (e.useful) cur.useful += 1;
    else cur.rejected += 1;
    map.set(id, cur);
  }
  return map;
}

/** Read trained channel weights; null when absent or invalid. */
export async function loadRankerWeights(
  vaultRoot: string,
): Promise<Partial<ChannelWeights> | null> {
  try {
    const raw = JSON.parse(await fs.readFile(path.join(vaultRoot, RANKER_FILENAME), 'utf8'));
    const parsed = RankerFileSchema.safeParse(raw);
    return parsed.success ? parsed.data.weights : null;
  } catch {
    return null;
  }
}

/** Persist weights only when held-out MRR did not regress. */
export async function saveRankerIfImproved(
  vaultRoot: string,
  file: RankerFile,
): Promise<boolean> {
  const parsed = RankerFileSchema.parse(file);
  if (parsed.heldOutMrr + 1e-9 < parsed.baselineMrr) return false;
  await fs.writeFile(
    path.join(vaultRoot, RANKER_FILENAME),
    `${JSON.stringify(parsed, null, 2)}\n`,
    'utf8',
  );
  return true;
}

/**
 * Mine synonyms from query logs: queries whose top hit is the same card
 * contribute their distinctive tokens to each other. Deterministic, no LLM.
 */
export function mineSynonyms(
  rows: Array<{ query: string; topId: string | null }>,
): Record<string, string[]> {
  const byHit = new Map<string, string[][]>();
  for (const row of rows) {
    if (!row.topId || !row.query.trim()) continue;
    const tokens = contentTokens(row.query).filter((t) => t.length >= 2);
    if (tokens.length === 0) continue;
    const list = byHit.get(row.topId) ?? [];
    list.push(tokens);
    byHit.set(row.topId, list);
  }
  const map = new Map<string, Set<string>>();
  for (const groups of byHit.values()) {
    if (groups.length < 2) continue;
    const all = new Set(groups.flat());
    for (const token of all) {
      const others = [...all].filter((t) => t !== token).slice(0, 4);
      if (others.length === 0) continue;
      const set = map.get(token) ?? new Set<string>();
      for (const o of others) set.add(o);
      map.set(token, set);
    }
  }
  const out: Record<string, string[]> = {};
  for (const [k, v] of map) out[k] = [...v].slice(0, 6);
  return out;
}

/** Expand a query with mined synonyms (deduped, capped). */
export function expandWithSynonyms(
  query: string,
  map: Record<string, string[]>,
): string[] {
  const out: string[] = [];
  for (const token of contentTokens(query)) {
    for (const syn of map[token] ?? []) {
      if (!out.includes(syn)) out.push(syn);
      if (out.length >= 8) return out;
    }
  }
  return out;
}

/** Load synonyms.json; empty map when missing. */
export async function loadSynonyms(vaultRoot: string): Promise<Record<string, string[]>> {
  try {
    const raw = JSON.parse(await fs.readFile(path.join(vaultRoot, SYNONYMS_FILENAME), 'utf8'));
    const parsed = SynonymFileSchema.safeParse(raw);
    return parsed.success ? parsed.data.map : {};
  } catch {
    return {};
  }
}

/** Write mined synonyms next to the vault config (local, gitignored with audit? no — small, safe to commit). */
export async function saveSynonyms(
  vaultRoot: string,
  map: Record<string, string[]>,
): Promise<void> {
  const body = SynonymFileSchema.parse({ version: '1', map });
  await fs.writeFile(
    path.join(vaultRoot, SYNONYMS_FILENAME),
    `${JSON.stringify(body, null, 2)}\n`,
    'utf8',
  );
}

/**
 * Coordinate search over channel weights. `score` returns held-out MRR.
 * A candidate is kept only when it beats the best held-out score so far.
 */
export async function trainChannelWeights(
  baseline: ChannelWeights,
  score: (weights: ChannelWeights) => Promise<number>,
): Promise<{ weights: ChannelWeights; baselineMrr: number; heldOutMrr: number }> {
  const baselineMrr = await score(baseline);
  let best = { ...baseline };
  let bestMrr = baselineMrr;
  const keys: Array<keyof ChannelWeights> = ['fulltext', 'semantic', 'entity', 'anchor'];
  for (const key of keys) {
    for (const delta of [-0.2, 0.2]) {
      const candidate = { ...best, [key]: Math.max(0, Math.min(3, best[key] + delta)) };
      const mrr = await score(candidate);
      if (mrr > bestMrr + 1e-9) {
        best = candidate;
        bestMrr = mrr;
      }
    }
  }
  return { weights: best, baselineMrr, heldOutMrr: bestMrr };
}
