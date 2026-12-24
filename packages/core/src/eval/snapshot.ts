import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { EvalAblation, KnowledgeAsset } from '@kmind/shared';
import { createVault } from '../storage/vault.js';
import { SqliteStore } from '../storage/sqlite-store.js';
import { defaultEmbedder } from '../embedding/resolve.js';
import { indexAssetVectors } from '../embedding/index-vectors.js';
import type { Embedder } from '../embedding/types.js';

const SEMANTIC_TYPES: ReadonlySet<string> = new Set(['concept']);
const LESSON_TYPES: ReadonlySet<string> = new Set([
  'pitfall',
  'best_practice',
  'problem_solution',
]);

/**
 * Build an isolated snapshot vault for one eval ablation layer.
 * Copies assets from sourceStore into targetRoot (fresh vault dir) and cleans
 * up via cleanup() when the eval run finishes. Vectors come from `embedder`
 * (offline n-gram default) except under `no_vectors`; `no_graph` strips
 * related/links edges; `no_entities` leaves the entity layer empty.
 */
export async function buildEvalSnapshot(
  sourceStore: SqliteStore,
  ablation: EvalAblation,
  targetRoot: string,
  opts: { embedder?: Embedder } = {},
): Promise<{ store: SqliteStore; cleanup: () => Promise<void> }> {
  const sourceAssets = await sourceStore.queryAssets({ limit: 100_000 });
  let cloned: KnowledgeAsset[] = sourceAssets.map((a) => ({
    ...a,
    tags: [...(a.tags ?? [])],
    related: [...(a.related ?? [])],
    links: (a.links ?? []).map((l) => ({ ...l })),
    metadata: { ...(a.metadata ?? {}) },
  }));

  if (ablation === 'no_anchors') {
    cloned = cloned.map((a) => {
      const metadata = { ...(a.metadata ?? {}) };
      delete metadata.anchors;
      delete metadata.codeAnchors;
      return {
        ...a,
        body: stripCodeAnchorSection(a.body),
        metadata,
      };
    });
  }

  if (ablation === 'no_graph') {
    cloned = cloned.map((a) => ({ ...a, related: [], links: [] }));
  }

  const removedIds = new Set<string>();
  if (ablation === 'no_semantics') {
    for (const a of cloned) {
      if (SEMANTIC_TYPES.has(a.type)) removedIds.add(a.id);
    }
  } else if (ablation === 'no_lessons') {
    for (const a of cloned) {
      if (LESSON_TYPES.has(a.type)) removedIds.add(a.id);
    }
  }
  if (removedIds.size > 0) {
    cloned = cloned
      .filter((a) => !removedIds.has(a.id))
      .map((a) => ({
        ...a,
        related: a.related.filter((id) => !removedIds.has(id)),
        links: a.links.filter((l) => !removedIds.has(l.id)),
      }));
  }

  // Keep metadata.links in sync with cleaned links so upsert does not revive
  // edges to removed assets.
  cloned = cloned.map((a) => {
    const metadata = { ...(a.metadata ?? {}) };
    if (a.links.length > 0) {
      metadata.links = a.links;
    } else {
      delete metadata.links;
    }
    return { ...a, metadata };
  });

  const vault = createVault(targetRoot);
  await vault.init();
  const store = new SqliteStore(vault.indexPath);
  await store.migrate();
  // Two passes: assets first (FK target), then relations/links.
  for (const a of cloned) {
    const metadata = { ...(a.metadata ?? {}) };
    delete metadata.links;
    await store.upsertAsset({ ...a, related: [], links: [], metadata });
  }
  for (const a of cloned) {
    await store.upsertAsset(a);
  }
  if (ablation === 'no_entities') store.clearEntities();
  if (ablation !== 'no_vectors') {
    await indexAssetVectors(store, opts.embedder ?? defaultEmbedder(), cloned);
  }

  return {
    store,
    cleanup: async () => {
      store.close();
      await fs.rm(targetRoot, { recursive: true, force: true });
    },
  };
}

/** Remove the `## 代码锚点` section (until next `## ` heading or EOF). */
function stripCodeAnchorSection(body: string): string {
  const lines = body.split('\n');
  const out: string[] = [];
  let skipping = false;
  for (const line of lines) {
    if (/^##\s+代码锚点\s*$/.test(line.trim())) {
      skipping = true;
      continue;
    }
    if (skipping && /^##\s+/.test(line)) {
      skipping = false;
    }
    if (!skipping) out.push(line);
  }
  return out.join('\n');
}

/** Resolve a snapshot target root under workDir (unique per ablation). */
export async function makeEvalSnapshotRoot(
  workDir: string,
  ablation: EvalAblation,
): Promise<string> {
  return fs.mkdtemp(path.join(workDir, `kmind-eval-${ablation}-`));
}
