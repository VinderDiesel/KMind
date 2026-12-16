import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createVault, SqliteStore } from '@kmind/core';
import { assertProjectRecallGate } from '@kmind/core';
import { KMindError } from '@kmind/shared';

describe('capture recall gate', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-recall-gate-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('block mode rejects project capture without recent recall', async () => {
    const vault = createVault(dir);
    await vault.init();
    const cfg = await vault.getConfig();
    cfg.recall = { gate: 'block', windowHours: 24 };
    await vault.saveConfig(cfg);
    const store = new SqliteStore(vault.indexPath);
    await store.migrate();
    await expect(
      assertProjectRecallGate(vault, store, 'demo-app'),
    ).rejects.toMatchObject({
      category: 'RECALL_GATE',
    } satisfies Partial<KMindError>);
    store.close();
  });

  it('warn mode allows capture without recent recall', async () => {
    const vault = createVault(dir);
    await vault.init();
    const cfg = await vault.getConfig();
    cfg.recall = { gate: 'warn', windowHours: 24 };
    await vault.saveConfig(cfg);
    const store = new SqliteStore(vault.indexPath);
    await store.migrate();
    await expect(
      assertProjectRecallGate(vault, store, 'demo-app'),
    ).resolves.toBeUndefined();
    store.close();
  });

  it('personal project is exempt from block gate', async () => {
    const vault = createVault(dir);
    await vault.init();
    const cfg = await vault.getConfig();
    cfg.recall = { gate: 'block', windowHours: 24 };
    await vault.saveConfig(cfg);
    const store = new SqliteStore(vault.indexPath);
    await store.migrate();
    await expect(
      assertProjectRecallGate(vault, store, 'personal'),
    ).resolves.toBeUndefined();
    store.close();
  });
});
