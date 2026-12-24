import type { SqliteStore } from '../storage/sqlite-store.js';

export interface LinkSuggestion {
  fromId: string;
  toId: string;
  sharedEntities: string[];
  score: number;
}

/**
 * Propose `related_to` edges between cards that share at least `minShared`
 * entities and have no edge yet. Suggestions only — nothing is written.
 */
export async function suggestLinks(
  store: SqliteStore,
  opts: { minShared?: number; limit?: number } = {},
): Promise<LinkSuggestion[]> {
  const minShared = Math.max(2, opts.minShared ?? 2);
  const limit = Math.min(100, Math.max(1, opts.limit ?? 20));
  const stats = await store.entityStats(300);
  const mentions = await store.entityMentions(stats.map((s) => s.id));
  const byAsset = new Map<string, Set<string>>();
  for (const m of mentions) {
    const set = byAsset.get(m.assetId) ?? new Set<string>();
    set.add(m.entityId);
    byAsset.set(m.assetId, set);
  }
  const relations = await store.getRelations();
  const linked = new Set(relations.map((r) => [r.fromId, r.toId].sort().join('\u0000')));
  const ids = [...byAsset.keys()];
  const out: LinkSuggestion[] = [];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = ids[i]!;
      const b = ids[j]!;
      if (linked.has([a, b].sort().join('\u0000'))) continue;
      const shared = [...byAsset.get(a)!].filter((e) => byAsset.get(b)!.has(e));
      if (shared.length < minShared) continue;
      out.push({ fromId: a, toId: b, sharedEntities: shared.slice(0, 8), score: shared.length });
    }
  }
  return out.sort((x, y) => y.score - x.score).slice(0, limit);
}

/** Cards anchored under a module path prefix, for a module overview. */
export async function moduleOverview(
  store: SqliteStore,
  modulePath: string,
  limit = 20,
): Promise<Array<{ id: string; title: string; type: string; files: string[] }>> {
  const prefix = modulePath.trim().replace(/^\.\//, '').toLowerCase();
  if (prefix.length < 2) return [];
  const rows = await store.listAnchorRows();
  const filesByAsset = new Map<string, Set<string>>();
  for (const row of rows) {
    if (row.file !== prefix && !row.file.startsWith(`${prefix}/`) && !row.file.startsWith(prefix)) {
      continue;
    }
    const set = filesByAsset.get(row.assetId) ?? new Set<string>();
    set.add(row.file);
    filesByAsset.set(row.assetId, set);
  }
  const assets = await store.getAssets([...filesByAsset.keys()]);
  return [...filesByAsset.entries()]
    .map(([id, files]) => {
      const asset = assets.get(id);
      if (!asset) return null;
      return { id, title: asset.title, type: asset.type, files: [...files].slice(0, 6) };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .slice(0, Math.min(50, Math.max(1, limit)));
}
