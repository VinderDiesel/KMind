import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createVault } from '../storage/vault.js';
import { SqliteStore } from '../storage/sqlite-store.js';
import { createQueryEngine } from './engine.js';

describe('query engine status channels', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-engine-status-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('given fresh vault when status then channels booleans present', async () => {
    const vault = createVault(path.join(dir, 'vault'));
    await vault.init();
    const store = new SqliteStore(vault.indexPath);
    await store.migrate();
    try {
      const engine = createQueryEngine(vault, store);
      const status = await engine.status();
      const channels = status.channels as {
        mcp: boolean;
        cli: boolean;
        rawFiles: boolean;
      };
      expect(typeof channels.mcp).toBe('boolean');
      expect(channels.mcp).toBe(true);
      expect(typeof channels.cli).toBe('boolean');
      // vault.init creates knowledge/ → rawFiles fallback is available.
      expect(channels.rawFiles).toBe(true);
    } finally {
      store.close();
    }
  });
});
