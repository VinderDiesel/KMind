import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createKnowledgeAsset, resetFactoryCounters } from '@kmind/shared';
import { createVault } from '../storage/vault.js';
import { SqliteStore } from '../storage/sqlite-store.js';
import { buildFusedGlobalGraph } from './multi-vault-graph.js';

describe('buildFusedGlobalGraph', () => {
  let dir: string;
  let projectStore: SqliteStore;
  let personalStore: SqliteStore;

  beforeEach(async () => {
    resetFactoryCounters();
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-fusion-'));
    const pv = createVault(path.join(dir, 'project'));
    await pv.init();
    projectStore = new SqliteStore(pv.indexPath);
    await projectStore.migrate();
    const sv = createVault(path.join(dir, 'personal'));
    await sv.init();
    personalStore = new SqliteStore(sv.indexPath);
    await personalStore.migrate();
  });

  afterEach(() => {
    projectStore.close();
    personalStore.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('given two vaults with a duplicate title when fuse then folds node and dedupes links', async () => {
    await projectStore.upsertAsset(
      createKnowledgeAsset({
        id: 'k-2026-01-01-002',
        title: 'project only',
        type: 'pitfall',
        project: 'alpha',
      }),
    );
    const a = createKnowledgeAsset({
      id: 'k-2026-01-01-001',
      title: 'shared concept',
      type: 'concept',
      project: 'alpha',
    });
    a.related = ['k-2026-01-01-002'];
    await projectStore.upsertAsset(a);

    // personal has same title+type (different id) + one unique node
    await personalStore.upsertAsset(
      createKnowledgeAsset({
        id: 'k-2026-02-01-002',
        title: 'personal only',
        type: 'best_practice',
      }),
    );
    const c = createKnowledgeAsset({
      id: 'k-2026-02-01-001',
      title: 'shared concept',
      type: 'concept',
    });
    c.related = ['k-2026-02-01-002'];
    await personalStore.upsertAsset(c);

    const g = await buildFusedGlobalGraph({
      project: { store: projectStore },
      personal: { store: personalStore },
    });
    expect(g.mode).toBe('fusion');
    expect(g.vaults).toEqual({ project: true, personal: true });
    expect(g.nodes).toHaveLength(3);
    const folded = g.nodes.find((n) => n.title === 'shared concept');
    expect(folded?.vault).toBe('project');
    expect(folded?.alsoInPersonal).toBe(true);
    expect(g.nodes.some((n) => n.vault === 'personal' && n.title === 'personal only')).toBe(true);
    // no cross-vault edges; each link tagged with its origin vault
    expect(g.links.every((l) => l.vault === 'project' || l.vault === 'personal')).toBe(true);
    const keys = g.links.map((l) => `${l.vault}|${l.source}|${l.target}|${l.relationType}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(g.links).toHaveLength(2);
  });

  it('given missing personal vault when fuse then returns project only without throwing', async () => {
    await projectStore.upsertAsset(
      createKnowledgeAsset({
        id: 'k-2026-01-01-001',
        title: 'only project',
        type: 'pitfall',
        project: 'alpha',
      }),
    );
    const g = await buildFusedGlobalGraph({ project: { store: projectStore } });
    expect(g.vaults).toEqual({ project: true, personal: false });
    expect(g.nodes).toHaveLength(1);
    expect(g.nodes[0]?.vault).toBe('project');
  });
});
