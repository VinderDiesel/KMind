import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createVault, PROJECT_VAULT_DIRNAME } from '@kmind/core';
import { collectReadyStatus } from './status.js';

describe('collectReadyStatus', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-status-'));
    spawnSync('git', ['init'], { cwd: dir, encoding: 'utf8' });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    vi.unstubAllGlobals();
  });

  it('given no vault when status then not ready', async () => {
    const snap = await collectReadyStatus({ cwd: dir });
    expect(snap.ready).toBe(false);
    expect(snap.mode).toBe('project');
    expect(snap.vault.exists).toBe(false);
    expect(snap.next).toMatch(/kmind setup/);
  });

  it('given vault without mcp pin when status then ready and hints project pin', async () => {
    const vaultPath = path.join(dir, PROJECT_VAULT_DIRNAME);
    const vault = createVault(vaultPath);
    await vault.init();

    const snap = await collectReadyStatus({ cwd: dir });
    expect(snap.vault.exists).toBe(true);
    expect(snap.ready).toBe(true);
    expect(snap.mcpPin.pinned).toBe(false);
    expect(snap.next).toMatch(/kmind setup agent|kmind doctor --agent/i);
  });

  it('given portable project mcp when status then does not demand absolute pin', async () => {
    const vaultPath = path.join(dir, PROJECT_VAULT_DIRNAME);
    await createVault(vaultPath).init();
    mkdirSync(path.join(dir, '.cursor'), { recursive: true });
    writeFileSync(
      path.join(dir, '.cursor', 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          kmind: {
            command: 'kmind',
            args: ['--vault', '.kmind-knowledge', 'mcp-serve'],
          },
        },
      }),
      'utf8',
    );
    const snap = await collectReadyStatus({ cwd: dir });
    expect(snap.next).not.toMatch(/project pin/i);
  });

  it('given vault and pinned mcp when status then ready', async () => {
    const vaultPath = path.join(dir, PROJECT_VAULT_DIRNAME);
    const vault = createVault(vaultPath);
    await vault.init();

    const mcpDir = path.join(dir, '.cursor');
    mkdirSync(mcpDir, { recursive: true });
    writeFileSync(
      path.join(mcpDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          kmind: {
            command: 'node',
            args: ['/cli.js', '--vault', vaultPath, 'mcp-serve'],
          },
        },
      }),
      'utf8',
    );

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ ok: true }),
      })),
    );

    const snap = await collectReadyStatus({ cwd: dir });
    expect(snap.ready).toBe(true);
    expect(snap.mcpPin.pinned).toBe(true);
    expect(snap.next).toMatch(/Reload IDE/);
  });
});
