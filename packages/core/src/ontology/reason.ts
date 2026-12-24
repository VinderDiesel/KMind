import type { Ontology } from '@kmind/shared';

/** Class plus every ancestor, nearest first. Cycles stop the walk. */
export function classLineage(ontology: Ontology, className: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  let cur: string | undefined = className;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    out.push(cur);
    cur = ontology.classes[cur]?.parent;
  }
  return out;
}

/** True when `className` is `ancestor` or inherits from it. */
export function isA(ontology: Ontology, className: string, ancestor: string): boolean {
  return classLineage(ontology, className).includes(ancestor);
}

export interface EdgeCheck {
  ok: boolean;
  reason?: string;
}

/**
 * Domain/range check with inheritance: the source class must be the
 * relation's `from` (or a subclass) and the target likewise for `to`.
 * Unknown relations and unknown classes are rejected.
 */
export function checkEdge(
  ontology: Ontology,
  relation: string,
  fromClass: string,
  toClass: string,
): EdgeCheck {
  const def = ontology.relations[relation];
  if (!def) return { ok: false, reason: `unknown relation ${relation}` };
  if (!ontology.classes[fromClass] || !ontology.classes[toClass]) {
    return { ok: false, reason: 'unknown class' };
  }
  if (def.from && !isA(ontology, fromClass, def.from)) {
    return { ok: false, reason: `${fromClass} is not a ${def.from}` };
  }
  if (def.to && !isA(ontology, toClass, def.to)) {
    return { ok: false, reason: `${toClass} is not a ${def.to}` };
  }
  return { ok: true };
}

/**
 * Transitive closure of one relation. `supersedes` and `part_of` are treated
 * as transitive even when the vault ontology omits the flag, because the
 * product semantics are transitive (A supersedes B supersedes C ⇒ A supersedes C).
 */
export function transitiveClosure(
  ontology: Ontology,
  relation: string,
  edges: Array<{ fromId: string; toId: string; relationType: string }>,
): Array<{ fromId: string; toId: string }> {
  const def = ontology.relations[relation];
  const transitive = def?.transitive === true || relation === 'supersedes' || relation === 'part_of';
  const direct = edges.filter((e) => e.relationType === relation);
  if (!transitive) return direct.map((e) => ({ fromId: e.fromId, toId: e.toId }));
  const adj = new Map<string, string[]>();
  for (const e of direct) {
    const list = adj.get(e.fromId) ?? [];
    list.push(e.toId);
    adj.set(e.fromId, list);
  }
  const out: Array<{ fromId: string; toId: string }> = [];
  const seen = new Set<string>();
  for (const start of adj.keys()) {
    const stack = [...(adj.get(start) ?? [])];
    const reached = new Set<string>();
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (reached.has(cur)) continue;
      reached.add(cur);
      for (const next of adj.get(cur) ?? []) stack.push(next);
    }
    for (const toId of reached) {
      const key = `${start}\u0000${toId}`;
      if (seen.has(key) || start === toId) continue;
      seen.add(key);
      out.push({ fromId: start, toId });
    }
  }
  return out;
}

const hitCounts = new Map<string, number>();

/** Count a retrieval hit for a class (feeds ontology promotion review). */
export function recordClassHit(className: string): void {
  if (!className) return;
  hitCounts.set(className, (hitCounts.get(className) ?? 0) + 1);
}

/** Snapshot of retrieval hits by ontology class. */
export function classHitCounts(): Record<string, number> {
  return Object.fromEntries(hitCounts);
}
