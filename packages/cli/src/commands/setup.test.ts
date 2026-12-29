import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  createVault,
  PROJECT_VAULT_DIRNAME,
  SqliteStore,
} from '@kmind/core';
import type { AppContext } from '../context.js';
import { cmdSetup, resolveSetupProjectMode } from './setup.js';
import { collectReadyStatus } from './status.js';

describe('resolveSetupProjectMode', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-setup-mode-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('given git repo when auto then project mode', async () => {
    spawnSync('git', ['init'], { cwd: dir, encoding: 'utf8' });
    await expect(resolveSetupProjectMode({ cwd: dir })).resolves.toBe(true);
  });

  it('given no git when auto then personal mode', async () => {
    await expect(resolveSetupProjectMode({ cwd: dir })).resolves.toBe(false);
  });

  it('given both flags when resolve then throws', async () => {
    await expect(
      resolveSetupProjectMode({ project: true, personal: true, cwd: dir }),
    ).rejects.toThrow(/only one of --project or --personal/);
  });
});

describe('cmdSetup', () => {
  let dir: string;
  let ctx: AppContext;

  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-setup-'));
    spawnSync('git', ['init'], { cwd: dir, encoding: 'utf8' });
    const homeVault = createVault(path.join(dir, 'home-vault'));
    await homeVault.init();
    const store = new SqliteStore(homeVault.indexPath);
    await store.migrate();
    ctx = {
      vault: homeVault,
      store,
      json: true,
      registry: {} as AppContext['registry'],
      evolver: {} as AppContext['evolver'],
      assetTypes: {} as AppContext['assetTypes'],
      vaultScope: 'personal',
    };
  });

  afterEach(() => {
    ctx.store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('given git repo when setup then creates project vault and pins cursor project mcp', async () => {
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = (() => true) as typeof process.stdout.write;
    try {
      await cmdSetup(ctx, { cwd: dir, homedir: dir });
    } finally {
      process.stdout.write = origWrite;
    }

    const vaultPath = path.join(dir, PROJECT_VAULT_DIRNAME);
    expect(existsSync(path.join(vaultPath, 'config.yaml'))).toBe(true);
    expect(existsSync(path.join(dir, 'AGENTS.md'))).toBe(true);

    const mcpPath = path.join(dir, '.cursor', 'mcp.json');
    expect(existsSync(mcpPath)).toBe(true);
    const mcp = JSON.parse(readFileSync(mcpPath, 'utf8')) as {
      mcpServers: { kmind: { args: string[] } };
    };
    expect(mcp.mcpServers.kmind.args).toContain('--vault');
    expect(mcp.mcpServers.kmind.args).toContain(vaultPath);

    const status = await collectReadyStatus({ cwd: dir });
    expect(status.ready).toBe(true);
    expect(status.mcpPin.pinned).toBe(true);
  });

  it('given separate agent home when setup then global cursor mcp stays unpinned and project mcp pins', async () => {
    const agentHome = path.join(dir, 'agent-home');
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = (() => true) as typeof process.stdout.write;
    try {
      await cmdSetup(ctx, { cwd: dir, homedir: agentHome });
    } finally {
      process.stdout.write = origWrite;
    }

    const globalParsed = JSON.parse(
      readFileSync(path.join(agentHome, '.cursor', 'mcp.json'), 'utf8'),
    ) as { mcpServers: { kmind: { args: string[] } } };
    expect(globalParsed.mcpServers.kmind.args).not.toContain('--vault');
    expect(
      existsSync(path.join(agentHome, '.cursor', 'hooks', 'kmind-inject-vault-path.mjs')),
    ).toBe(true);
    expect(
      readFileSync(path.join(agentHome, '.cursor', 'hooks.json'), 'utf8'),
    ).toContain('kmind-inject-vault-path.mjs');
    const projectMcp = JSON.parse(
      readFileSync(path.join(dir, '.cursor', 'mcp.json'), 'utf8'),
    ) as { mcpServers: { kmind: { args: string[] } } };
    expect(projectMcp.mcpServers.kmind.args).toContain('--vault');
    expect(projectMcp.mcpServers.kmind.args).toContain(
      path.join(dir, PROJECT_VAULT_DIRNAME),
    );
    expect(existsSync(path.join(dir, 'AGENTS.md'))).toBe(true);
  });

  it('given already setup when setup again then stays ready', async () => {
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = (() => true) as typeof process.stdout.write;
    try {
      await cmdSetup(ctx, { cwd: dir, homedir: dir });
      await cmdSetup(ctx, { cwd: dir, homedir: dir });
    } finally {
      process.stdout.write = origWrite;
    }
    const status = await collectReadyStatus({ cwd: dir });
    expect(status.ready).toBe(true);
  });
});
