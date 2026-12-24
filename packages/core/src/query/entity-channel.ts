import { classifySpan, entityId, type EntityKind } from '../entity/extract.js';
import { contentTokens } from '../text/segment.js';
import type { ExtraChannel } from './retrieve.js';
import type { SearchResult } from './types.js';

/**
 * Link query tokens to stored entities, then score cards by the rarity of
 * the entities they mention (a card sharing a rare symbol beats one sharing
 * a ubiquitous term).
 */
export const entityChannel: ExtraChannel = async (store, q, fetchLimit) => {
  const query = q.query ?? '';
  const names = new Set<string>();
  for (const token of contentTokens(query)) {
    const kind = classifySpan(token);
    if (kind) names.add(token.toLowerCase());
    else if (token.length >= 2) names.add(token.toLowerCase());
  }
  for (const file of q.files ?? []) names.add(file.toLowerCase());
  if (names.size === 0) return { list: null };

  const entities = await store.findEntitiesByName([...names].slice(0, 32));
  if (entities.length === 0) return { list: null };
  const mentions = await store.entityMentions(entities.map((e) => e.id));
  const freq = new Map<string, number>();
  for (const m of mentions) freq.set(m.entityId, (freq.get(m.entityId) ?? 0) + 1);
  const scores = new Map<string, number>();
  for (const m of mentions) {
    const df = freq.get(m.entityId) ?? 1;
    scores.set(m.assetId, (scores.get(m.assetId) ?? 0) + 1 / Math.sqrt(df));
  }
  const assets = await store.getAssets([...scores.keys()]);
  const hits: SearchResult[] = [];
  for (const [id, score] of scores) {
    const asset = assets.get(id);
    if (!asset) continue;
    if (q.project && asset.project !== q.project) continue;
    if (q.type && asset.type !== q.type) continue;
    hits.push({ asset, score, matchedBy: ['entity'] });
  }
  hits.sort((a, b) => b.score - a.score);
  return { list: { channel: 'entity', weight: 0.8, hits: hits.slice(0, fetchLimit) } };
};

/** Entity ids a query would link, for diagnostics. */
export function linkedEntityIds(query: string): string[] {
  const out: string[] = [];
  for (const token of contentTokens(query)) {
    const kind: EntityKind | null = classifySpan(token);
    if (!kind) continue;
    out.push(entityId(kind, token));
  }
  return out;
}
