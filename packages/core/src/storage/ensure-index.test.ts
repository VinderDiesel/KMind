import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createKnowledgeAsset, resetFactoryCounters } from '@kmind/shared';
import { MarkdownStore } from './markdown-store.js';
import { SqliteStore } from './sqlite-store.js';
import { createVault, type Vault } from './vault.js';
import { ensureVaultIndex } from './ensure-index.js';

describe('ensureVaultIndex', () => {
  let dir: string;
  let vault: Vault;
  let store: SqliteStore;

  beforeEach(async () => {
    resetFactoryCounters();
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-ensure-index-'));
    vault = createVault(path.join(dir, '.kmind-knowledge'));
    await vault.init();
    store = new SqliteStore(vault.indexPath);
    await store.migrate();
    const md = new MarkdownStore(vault.knowledgeDir);
    await md.write(
      createKnowledgeAsset({
        id: 'k-2026-12-30-091',
        title: 'index rebuild fixture',
        type: 'pitfall',
        project: 'demo',
        body: 'markdown exists, index empty',
      }),
    );
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('given markdown cards and empty index when ensureVaultIndex then rebuilds', async () => {
    const result = await ensureVaultIndex(vault, store);
    expect(result.rebuilt).toBe(true);
    expect(result.assetCount).toBe(1);
    expect(await store.countAssets()).toBe(1);
  });

  it('given populated index when ensureVaultIndex then does not rebuild', async () => {
    await store.rebuildFromMarkdown(vault.knowledgeDir, { embedder: null });
    const before = await store.countAssets();
    const result = await ensureVaultIndex(vault, store);
    expect(result.rebuilt).toBe(false);
    expect(result.assetCount).toBe(before);
  });
});
