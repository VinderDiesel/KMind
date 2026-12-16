import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createKnowledgeAsset, resetFactoryCounters } from '@kmind/shared';
import { createVault, SqliteStore } from '../index.js';
import { findDependents } from './dependents.js';

describe('findDependents', () => {
  let dir: string;
  let store: SqliteStore;

  beforeEach(async () => {
    resetFactoryCounters();
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-deps-'));
    const vault = createVault(path.join(dir, 'vault'));
    await vault.init();
    store = new SqliteStore(vault.indexPath);
    await store.migrate();
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('given derives_from and related inbound edges when finding dependents then returns both with relation', async () => {
    const b = createKnowledgeAsset({
      id: 'k-2026-11-12-001',
      title: 'B 目标',
      project: 'p',
    });
    const a = createKnowledgeAsset({
      id: 'k-2026-11-12-002',
      title: 'A 派生',
      project: 'p',
      links: [{ id: b.id, relation: 'derives_from' }],
    });
    const c = createKnowledgeAsset({
      id: 'k-2026-11-12-003',
      title: 'C 相关',
      project: 'p',
      related: [b.id],
    });
    await store.upsertAsset(b);
    await store.upsertAsset(a);
    await store.upsertAsset(c);

    const deps = await findDependents(store, b.id);
    expect(deps).toHaveLength(2);
    const byId = new Map(deps.map((d) => [d.id, d]));
    expect(byId.get(a.id)).toMatchObject({
      title: 'A 派生',
      relation: 'derives_from',
    });
    expect(byId.get(c.id)).toMatchObject({
      title: 'C 相关',
      relation: 'related_to',
    });
  });

  it('given supersedes inbound edge when finding dependents then excluded', async () => {
    const old = createKnowledgeAsset({
      id: 'k-2026-11-12-004',
      title: 'old',
      project: 'p',
    });
    const neu = createKnowledgeAsset({
      id: 'k-2026-11-12-005',
      title: 'new',
      project: 'p',
      links: [{ id: old.id, relation: 'supersedes' }],
    });
    await store.upsertAsset(old);
    await store.upsertAsset(neu);
    const deps = await findDependents(store, old.id);
    expect(deps).toEqual([]);
  });
});
