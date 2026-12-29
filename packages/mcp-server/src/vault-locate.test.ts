import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createVault, PROJECT_VAULT_DIRNAME } from '@kmind/core';
import {
  resolveExplicitProjectVault,
  toolNeedsProjectVault,
} from './vault-locate.js';

describe('vault-locate', () => {
  let dir: string;

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'kmind-vault-locate-')));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('resolves project root and .kmind-knowledge to the project vault', async () => {
    const repo = path.join(dir, 'repo');
    const vault = path.join(repo, PROJECT_VAULT_DIRNAME);
    mkdirSync(repo, { recursive: true });
    await createVault(vault).init();

    expect(await resolveExplicitProjectVault(repo)).toBe(vault);
    expect(await resolveExplicitProjectVault(vault)).toBe(vault);
  });

  it('rejects relative paths and directories that are not project vaults', async () => {
    await expect(resolveExplicitProjectVault('.kmind-knowledge')).rejects.toThrow(
      /绝对路径/,
    );
    await expect(resolveExplicitProjectVault(dir)).rejects.toThrow(/不是项目知识库/);
  });

  it('personal-only calls do not require a project vault', () => {
    expect(toolNeedsProjectVault('kmind_pack', { query: 'x' })).toBe(true);
    expect(
      toolNeedsProjectVault('kmind_pack', { query: 'x', scope: 'personal' }),
    ).toBe(false);
    expect(
      toolNeedsProjectVault('kmind_capture', { project: 'personal' }),
    ).toBe(false);
    expect(toolNeedsProjectVault('kmind_experience_capture', {})).toBe(false);
    expect(toolNeedsProjectVault('kmind_vaults', {})).toBe(false);
  });
});
