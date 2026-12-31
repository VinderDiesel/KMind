import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createVault } from './vault.js';

describe('Vault.init', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-vault-init-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('given new project vault when init then config vaultPath is relative', async () => {
    const vault = createVault(path.join(dir, '.kmind-knowledge'));
    await vault.init();
    const config = await vault.getConfig();
    expect(config.vaultPath).toBe('.kmind-knowledge');
  });
});
