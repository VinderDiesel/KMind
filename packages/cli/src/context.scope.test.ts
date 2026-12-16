import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createVault, PROJECT_VAULT_DIRNAME } from '@kmind/core';
import { resolveScopeContext } from './context.js';

describe('resolveScopeContext config.search.scope', () => {
  let root: string;
  let prevHome: string | undefined;
  let prevPersonal: string | undefined;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'kmind-scope-ctx-'));
    prevHome = process.env.KMIND_HOME;
    prevPersonal = process.env.KMIND_PERSONAL_VAULT;
    process.env.KMIND_HOME = path.join(root, 'personal-home');
    delete process.env.KMIND_PERSONAL_VAULT;
  });

  afterEach(() => {
    if (prevHome === undefined) delete process.env.KMIND_HOME;
    else process.env.KMIND_HOME = prevHome;
    if (prevPersonal === undefined) delete process.env.KMIND_PERSONAL_VAULT;
    else process.env.KMIND_PERSONAL_VAULT = prevPersonal;
    rmSync(root, { recursive: true, force: true });
  });

  it('given config search.scope=project when no CLI scope then uses project', async () => {
    const repo = path.join(root, 'repo');
    const vaultPath = path.join(repo, PROJECT_VAULT_DIRNAME);
    const vault = createVault(vaultPath);
    await vault.init();
    const cfg = await vault.getConfig();
    cfg.search = { ...cfg.search, scope: 'project' };
    await vault.saveConfig(cfg);

    const personal = createVault(path.join(root, 'personal-home'));
    await personal.init();
    const pcfg = await personal.getConfig();
    pcfg.experience = { ...pcfg.experience, enabled: true };
    await personal.saveConfig(pcfg);

    const scoped = await resolveScopeContext({ cwd: repo, json: true });
    expect(scoped.scope).toBe('project');
    expect(scoped.personalVaultAvailable).toBe(true);
    scoped.project?.store.close();
    scoped.personal?.store.close();
  });

  it('given config search.scope=project when --scope all then opens personal', async () => {
    const repo = path.join(root, 'repo');
    const vaultPath = path.join(repo, PROJECT_VAULT_DIRNAME);
    const vault = createVault(vaultPath);
    await vault.init();
    const cfg = await vault.getConfig();
    cfg.search = { ...cfg.search, scope: 'project' };
    await vault.saveConfig(cfg);

    const personal = createVault(path.join(root, 'personal-home'));
    await personal.init();
    const pcfg = await personal.getConfig();
    pcfg.experience = { ...pcfg.experience, enabled: true };
    await personal.saveConfig(pcfg);

    const scoped = await resolveScopeContext({
      cwd: repo,
      json: true,
      scope: 'all',
    });
    expect(scoped.scope).toBe('all');
    expect(scoped.personal).toBeDefined();
    expect(scoped.project).toBeDefined();
    scoped.project?.store.close();
    scoped.personal?.store.close();
  });

  it('given --scope project without project vault then errors clearly', async () => {
    // Init preferred personal path so resolvePersonalVaultRoot does not
    // fall back to the developer's real ~/.kmind.
    const personal = createVault(path.join(root, 'personal-home'));
    await personal.init();
    const bare = path.join(root, 'bare');
    mkdirSync(bare, { recursive: true });
    await expect(
      resolveScopeContext({ cwd: bare, json: true, scope: 'project' }),
    ).rejects.toThrow(/No project vault/i);
  });
});
