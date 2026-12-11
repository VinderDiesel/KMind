import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createVault } from '../storage/vault.js';
import {
  existingAllowlistPaths,
  ensurePersonalGitIgnore,
} from './sync.js';
import { ensureTaxonomy } from './taxonomy.js';

describe('personal git sync allowlist', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-sync-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('given missing taxonomy when existingAllowlist then omits taxonomy.yaml', async () => {
    const vault = createVault(dir);
    await vault.init();
    await rmSync(path.join(dir, 'taxonomy.yaml'), { force: true });
    const paths = await existingAllowlistPaths(vault);
    expect(paths).not.toContain('taxonomy.yaml');
    expect(paths).toContain('config.yaml');
    expect(paths).toContain('knowledge');
  });

  it('given ensureTaxonomy when existingAllowlist then includes taxonomy.yaml', async () => {
    const vault = createVault(dir);
    await vault.init();
    await ensureTaxonomy(vault);
    const paths = await existingAllowlistPaths(vault);
    expect(paths).toContain('taxonomy.yaml');
  });

  it('given ensureTaxonomy after delete when called then taxonomy.yaml returns', async () => {
    const vault = createVault(dir);
    await vault.init();
    rmSync(path.join(dir, 'taxonomy.yaml'), { force: true });
    expect(existsSync(path.join(dir, 'taxonomy.yaml'))).toBe(false);
    await ensureTaxonomy(vault);
    await ensurePersonalGitIgnore(vault);
    const paths = await existingAllowlistPaths(vault);
    expect(paths).toContain('taxonomy.yaml');
    expect(paths).toContain('.gitignore');
  });
});
