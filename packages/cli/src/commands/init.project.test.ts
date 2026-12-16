import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import {
  mkdtempSync,
  rmSync,
  existsSync,
  readFileSync,
  mkdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createVault, PROJECT_VAULT_DIRNAME } from '@kmind/core';
import { cmdInit } from './init.js';
import type { AppContext } from '../context.js';

describe('cmdInit --project', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-init-project-'));
    spawnSync('git', ['init'], { cwd: dir, encoding: 'utf8' });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('given git repo when init project then creates vault agents and hooks', async () => {
    const homeVault = createVault(path.join(dir, 'home-vault'));
    await homeVault.init();
    const { SqliteStore } = await import('@kmind/core');
    const store = new SqliteStore(homeVault.indexPath);
    await store.migrate();

    const ctx = {
      vault: homeVault,
      store,
      json: true,
      registry: {} as AppContext['registry'],
      evolver: {} as AppContext['evolver'],
      assetTypes: {} as AppContext['assetTypes'],
      adapters: [],
      vaultScope: 'project',
    } as AppContext;

    const chunks: Buffer[] = [];
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      chunks.push(Buffer.from(chunk));
      return true;
    }) as typeof process.stdout.write;
    try {
      await cmdInit(ctx, {
        project: true,
        cwd: dir,
        promptOrganize: false,
        organizeMode: 'proposals',
      });
    } finally {
      process.stdout.write = origWrite;
      store.close();
    }

    const vaultPath = path.join(dir, PROJECT_VAULT_DIRNAME);
    expect(existsSync(path.join(vaultPath, 'config.yaml'))).toBe(true);
    const cfg = await createVault(vaultPath).getConfig();
    expect(cfg.organize?.mode).toBe('proposals');
    expect(existsSync(path.join(vaultPath, '.gitignore'))).toBe(true);
    expect(existsSync(path.join(vaultPath, 'FEATURE_TREE.md'))).toBe(true);
    expect(existsSync(path.join(vaultPath, 'bootstrap-rules.yaml'))).toBe(true);
    expect(
      readFileSync(path.join(vaultPath, 'bootstrap-rules.yaml'), 'utf8'),
    ).toContain('pathGlob');
    expect(readFileSync(path.join(vaultPath, 'FEATURE_TREE.md'), 'utf8')).toContain(
      'kmind:feature-tree-guide',
    );
    expect(readFileSync(path.join(vaultPath, '.gitignore'), 'utf8')).toContain(
      'index.db',
    );
    expect(existsSync(path.join(dir, 'AGENTS.md'))).toBe(true);
    expect(existsSync(path.join(dir, '.githooks', 'pre-commit'))).toBe(true);
    const out = Buffer.concat(chunks).toString('utf8');
    expect(out).toContain('"ok":true');
  });

  it('given existing bootstrap-rules.yaml when re-init then does not overwrite', async () => {
    const homeVault = createVault(path.join(dir, 'home-vault'));
    await homeVault.init();
    const { SqliteStore } = await import('@kmind/core');
    const store = new SqliteStore(homeVault.indexPath);
    await store.migrate();
    const ctx = {
      vault: homeVault,
      store,
      json: true,
      registry: {} as AppContext['registry'],
      evolver: {} as AppContext['evolver'],
      assetTypes: {} as AppContext['assetTypes'],
      adapters: [],
      vaultScope: 'project',
    } as AppContext;

    const vaultPath = path.join(dir, PROJECT_VAULT_DIRNAME);
    mkdirSync(vaultPath, { recursive: true });
    const sentinel = 'version: "1"\nrules:\n  - pathGlob: "**/sentinel"\n    exclude: true\n';
    const { writeFileSync } = await import('node:fs');
    writeFileSync(path.join(vaultPath, 'bootstrap-rules.yaml'), sentinel, 'utf8');

    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = (() => true) as typeof process.stdout.write;
    try {
      await cmdInit(ctx, { project: true, cwd: dir });
    } finally {
      process.stdout.write = origWrite;
      store.close();
    }
    expect(
      readFileSync(path.join(vaultPath, 'bootstrap-rules.yaml'), 'utf8'),
    ).toBe(sentinel);
  });

  it('given ingest sources + policy when init project then persists config.ingest', async () => {
    const homeVault = createVault(path.join(dir, 'home-vault'));
    await homeVault.init();
    const { SqliteStore } = await import('@kmind/core');
    const store = new SqliteStore(homeVault.indexPath);
    await store.migrate();
    const ctx = {
      vault: homeVault,
      store,
      json: true,
      registry: {} as AppContext['registry'],
      evolver: {} as AppContext['evolver'],
      assetTypes: {} as AppContext['assetTypes'],
      adapters: [],
      vaultScope: 'project',
    } as AppContext;

    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = (() => true) as typeof process.stdout.write;
    try {
      await cmdInit(ctx, {
        project: true,
        cwd: dir,
        promptOrganize: false,
        organizeMode: 'off',
        ingestPolicy: 'draft',
        ingestSources: [
          { platform: 'fake', glob: '~/fake/**/*.jsonl', format: 'plain-jsonl' },
        ],
      });
    } finally {
      process.stdout.write = origWrite;
      store.close();
    }
    const cfg = await createVault(path.join(dir, PROJECT_VAULT_DIRNAME)).getConfig();
    expect(cfg.ingest.policy).toBe('draft');
    expect(cfg.ingest.enabled).toBe(true);
    expect(cfg.ingest.sources.some((s) => s.platform === 'fake')).toBe(true);
  });

  it('given selectOrganize when init project then persists organize.mode', async () => {
    const homeVault = createVault(path.join(dir, 'home-vault'));
    await homeVault.init();
    const { SqliteStore } = await import('@kmind/core');
    const store = new SqliteStore(homeVault.indexPath);
    await store.migrate();
    const ctx = {
      vault: homeVault,
      store,
      json: false,
      registry: {} as AppContext['registry'],
      evolver: {} as AppContext['evolver'],
      assetTypes: {} as AppContext['assetTypes'],
      adapters: [],
      vaultScope: 'project',
    } as AppContext;

    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = (() => true) as typeof process.stdout.write;
    try {
      await cmdInit(ctx, {
        project: true,
        cwd: dir,
        selectOrganize: async () => 'auto',
      });
    } finally {
      process.stdout.write = origWrite;
      store.close();
    }
    const cfg = await createVault(path.join(dir, PROJECT_VAULT_DIRNAME)).getConfig();
    expect(cfg.organize?.mode).toBe('auto');
  });

  it('given no git when init project then throws', async () => {
    const bare = mkdtempSync(path.join(tmpdir(), 'kmind-init-bare-'));
    mkdirSync(path.join(bare, 'subdir'), { recursive: true });
    const homeVault = createVault(path.join(bare, 'home-vault'));
    await homeVault.init();
    const { SqliteStore } = await import('@kmind/core');
    const store = new SqliteStore(homeVault.indexPath);
    await store.migrate();
    const ctx = {
      vault: homeVault,
      store,
      json: true,
      registry: {} as AppContext['registry'],
      evolver: {} as AppContext['evolver'],
      assetTypes: {} as AppContext['assetTypes'],
      adapters: [],
      vaultScope: 'project',
    } as AppContext;

    await expect(
      cmdInit(ctx, { project: true, cwd: path.join(bare, 'subdir') }),
    ).rejects.toThrow(/git repository/i);
    store.close();
    rmSync(bare, { recursive: true, force: true });
  });
});
