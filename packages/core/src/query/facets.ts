import type { KnowledgeAsset, PackFacet, PackFacetItem } from '@kmind/shared';
import type { SqliteStore } from '../storage/sqlite-store.js';
import { queryTokens } from '../text/segment.js';
import type { SearchResult } from './types.js';
import { extractLeadSummary } from '../experience/pattern-contract.js';

const PER_FACET = 2;
const SUMMARY_CHARS = 160;
const SECTION_CHARS = 220;

/** Token Jaccard, used as the MMR redundancy signal. */
export function tokenSimilarity(a: string, b: string): number {
  const sa = new Set(queryTokens(a));
  const sb = new Set(queryTokens(b));
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const t of sa) if (sb.has(t)) inter += 1;
  return inter / (sa.size + sb.size - inter);
}

function summaryOf(asset: KnowledgeAsset): string {
  const meta =
    typeof asset.metadata?.summary === 'string'
      ? asset.metadata.summary.trim()
      : '';
  const lead = extractLeadSummary(asset.body);
  const text =
    meta ||
    lead ||
    asset.body
      .split('\n')
      .filter((l) => !/^#{1,6}\s/.test(l.trim()))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
  return text.length <= SUMMARY_CHARS ? text : `${text.slice(0, SUMMARY_CHARS)}…`;
}

/**
 * Pick up to `k` hits by MMR: relevance minus similarity to already chosen
 * items, so a facet does not repeat near-duplicate cards.
 */
export function mmrSelect(hits: SearchResult[], k: number, lambda = 0.72): SearchResult[] {
  const pool = [...hits];
  const chosen: SearchResult[] = [];
  while (chosen.length < k && pool.length > 0) {
    let bestIdx = 0;
    let bestScore = -Infinity;
    for (let i = 0; i < pool.length; i++) {
      const cand = pool[i]!;
      const text = `${cand.asset.title} ${cand.asset.body.slice(0, 400)}`;
      let redundancy = 0;
      for (const c of chosen) {
        redundancy = Math.max(
          redundancy,
          tokenSimilarity(text, `${c.asset.title} ${c.asset.body.slice(0, 400)}`),
        );
      }
      const score = lambda * cand.score - (1 - lambda) * redundancy;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    chosen.push(pool.splice(bestIdx, 1)[0]!);
  }
  return chosen;
}

/**
 * Build per-type facets for the routed scenario. The focus card is excluded;
 * each facet keeps at most two MMR-selected hits, with the best matching
 * section attached so the Agent can act without a second pack.
 */
export async function buildFacets(
  store: SqliteStore,
  hits: SearchResult[],
  opts: {
    types: string[];
    focusId: string;
    query: string;
    includeSections: boolean;
  },
): Promise<PackFacet[]> {
  const facets: PackFacet[] = [];
  const sections = opts.includeSections
    ? await store.chunkMatches(opts.query, {
        limit: 40,
        assetIds: hits.map((h) => h.asset.id),
      })
    : [];
  const bestSection = new Map<string, { heading: string; excerpt: string }>();
  for (const s of sections) {
    if (bestSection.has(s.assetId)) continue;
    const excerpt = s.text.replace(/\s+/g, ' ').trim();
    bestSection.set(s.assetId, {
      heading: s.heading,
      excerpt: excerpt.length <= SECTION_CHARS ? excerpt : `${excerpt.slice(0, SECTION_CHARS)}…`,
    });
  }

  for (const type of opts.types) {
    const pool = hits.filter((h) => h.asset.type === type && h.asset.id !== opts.focusId);
    if (pool.length === 0) continue;
    const picked = mmrSelect(pool, PER_FACET);
    const items: PackFacetItem[] = picked.map((h) => {
      const section = bestSection.get(h.asset.id);
      return {
        id: h.asset.id,
        title: h.asset.title,
        type: h.asset.type,
        score: h.score,
        matchedBy: h.matchedBy,
        summary: summaryOf(h.asset),
        ...(section ? { matchedSections: [section] } : {}),
      };
    });
    facets.push({ type: type as PackFacet['type'], items });
  }
  return facets;
}
