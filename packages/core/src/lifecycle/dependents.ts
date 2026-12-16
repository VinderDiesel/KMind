import type { KnowledgeAsset, RelationType } from '@kmind/shared';

/** Outbound relations that imply the source card depends on the target card. */
export const DEPENDENT_RELATIONS: ReadonlySet<string> = new Set([
  'related_to',
  'derives_from',
  'solves',
  'verifies',
  'results_in',
  'part_of',
]);

export type DependentRelation =
  | 'related_to'
  | 'derives_from'
  | 'solves'
  | 'verifies'
  | 'results_in'
  | 'part_of';

export interface DependentRef {
  id: string;
  title: string;
  type: KnowledgeAsset['type'];
  relation: DependentRelation;
}

export interface DependencyRelationRow {
  fromId: string;
  toId: string;
  relationType: string;
}

export interface DependencyStore {
  getRelations(): Promise<DependencyRelationRow[]>;
  getAsset(id: string): Promise<KnowledgeAsset | null>;
}

/**
 * Reverse lookup: who points at `id` (inbound dependency edges).
 * Excludes supersedes/contradicts/mentions — those are not dependencies.
 */
export async function findDependents(
  store: DependencyStore,
  id: string,
): Promise<DependentRef[]> {
  const relations = await store.getRelations();
  const seen = new Set<string>();
  const out: DependentRef[] = [];
  for (const r of relations) {
    if (r.toId !== id) continue;
    if (r.fromId === id) continue;
    if (!DEPENDENT_RELATIONS.has(r.relationType)) continue;
    const key = `${r.fromId}:${r.relationType}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const asset = await store.getAsset(r.fromId);
    if (!asset) continue;
    out.push({
      id: asset.id,
      title: asset.title,
      type: asset.type,
      relation: r.relationType as DependentRelation,
    });
  }
  return out;
}

/** Type-narrowing helper for callers iterating raw relation rows. */
export function isDependentRelation(
  relationType: string,
): relationType is DependentRelation {
  return DEPENDENT_RELATIONS.has(relationType as RelationType);
}
