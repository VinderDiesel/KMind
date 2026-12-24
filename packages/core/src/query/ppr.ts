import type { SqliteStore } from '../storage/sqlite-store.js';
import type { SearchResult } from './types.js';

const RELATION_WEIGHTS: Record<string, number> = {
  solves: 1.0,
  verifies: 0.9,
  results_in: 0.8,
  derives_from: 0.7,
  part_of: 0.7,
  contradicts: 0.6,
  related_to: 0.5,
  mentions: 0.4,
  supersedes: 0.2,
};

const DAMPING = 0.85;
const ITERATIONS = 20;
const ENTITY_EDGE = 0.35;

/**
 * Personalized PageRank over the card graph plus card–entity mentions.
 * Seeds are the fused hits; mass flows along relation-weighted edges and
 * through shared entities, so a card linked only by a rare shared symbol
 * can still surface. Returns non-seed cards ordered by stationary mass.
 */
export async function personalizedPageRank(
  store: SqliteStore,
  seeds: SearchResult[],
  limit: number,
): Promise<SearchResult[]> {
  if (seeds.length === 0) return [];
  const relations = await store.getRelations();
  const nodes = new Set<string>();
  for (const s of seeds) nodes.add(s.asset.id);
  for (const r of relations) {
    nodes.add(r.fromId);
    nodes.add(r.toId);
  }
  // Entity nodes are prefixed so they cannot collide with asset ids.
  const entityMentions = await store.entityMentions(
    (await store.entityStats(400)).map((e) => e.id),
  );
  for (const m of entityMentions) nodes.add(m.assetId);

  const adj = new Map<string, Array<{ to: string; w: number }>>();
  const link = (a: string, b: string, w: number) => {
    const list = adj.get(a) ?? [];
    list.push({ to: b, w });
    adj.set(a, list);
  };
  for (const r of relations) {
    const w = RELATION_WEIGHTS[r.relationType] ?? 0.5;
    link(r.fromId, r.toId, w);
    link(r.toId, r.fromId, w);
  }
  for (const m of entityMentions) {
    const entityNode = `e:${m.entityId}`;
    nodes.add(entityNode);
    link(m.assetId, entityNode, ENTITY_EDGE);
    link(entityNode, m.assetId, ENTITY_EDGE);
  }

  const personalization = new Map<string, number>();
  const seedMass = seeds.reduce((s, h) => s + Math.max(h.score, 1e-6), 0);
  for (const s of seeds) personalization.set(s.asset.id, Math.max(s.score, 1e-6) / seedMass);

  let rank = new Map<string, number>();
  for (const id of nodes) rank.set(id, personalization.get(id) ?? 0);
  for (let iter = 0; iter < ITERATIONS; iter++) {
    const next = new Map<string, number>();
    for (const id of nodes) next.set(id, (1 - DAMPING) * (personalization.get(id) ?? 0));
    for (const [from, edges] of adj) {
      const mass = rank.get(from) ?? 0;
      if (mass === 0 || edges.length === 0) continue;
      const total = edges.reduce((s, e) => s + e.w, 0);
      for (const e of edges) {
        next.set(e.to, (next.get(e.to) ?? 0) + DAMPING * mass * (e.w / total));
      }
    }
    rank = next;
  }

  const seedIds = new Set(seeds.map((s) => s.asset.id));
  const ranked = [...rank.entries()]
    .filter(([id, mass]) => mass > 0 && !id.startsWith('e:') && !seedIds.has(id))
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit);
  const assets = await store.getAssets(ranked.map(([id]) => id));
  const out: SearchResult[] = [];
  for (const [id, mass] of ranked) {
    const asset = assets.get(id);
    if (!asset) continue;
    out.push({ asset, score: mass, matchedBy: ['graph'] });
  }
  return out;
}
