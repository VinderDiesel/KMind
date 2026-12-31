import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import os from 'node:os';
import {
  defaultPersonalVaultPath,
  findProjectVault,
  projectVaultPath,
  resolvePersonalVaultRoot,
  resolveVaultRoot,
  PROJECT_VAULT_DIRNAME,
} from './resolve-vault.js';

describe('resolveVaultRoot', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-resolve-vault-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('given explicit path when resolve then returns absolute explicit', async () => {
    const explicit = path.join(dir, 'custom-vault');
    const root = await resolveVaultRoot({ explicit, cwd: dir });
    expect(root).toBe(path.resolve(explicit));
  });

  it('given project vault with config when resolve from nested cwd then finds it', async () => {
    const vault = path.join(dir, PROJECT_VAULT_DIRNAME);
    mkdirSync(vault, { recursive: true });
    writeFileSync(path.join(vault, 'config.yaml'), 'version: 0.1.0\n', 'utf8');
    const nested = path.join(dir, 'packages', 'app');
    mkdirSync(nested, { recursive: true });

    const found = await findProjectVault(nested);
    const root = await resolveVaultRoot({ cwd: nested });

    expect(found).toBe(vault);
    expect(root).toBe(vault);
  });

  it('given no project vault when resolve then falls back to personal default', async () => {
    const root = await resolveVaultRoot({ cwd: dir });
    expect(root).toBe(await resolvePersonalVaultRoot());
  });

  it('given repo root when projectVaultPath then joins dirname', () => {
    expect(projectVaultPath(dir)).toBe(path.join(dir, PROJECT_VAULT_DIRNAME));
  });

  it('given relative explicit vault and repo cwd when resolve then opens project vault', async () => {
    const resolved = await resolveVaultRoot({
      explicit: '.kmind-knowledge',
      cwd: dir,
    });
    expect(resolved).toBe(path.join(dir, '.kmind-knowledge'));
  });
});

describe('defaultPersonalVaultPath', () => {
  it('given darwin when default then uses ~/.kmind', () => {
    const home = path.join(dirSafe(), 'home');
    expect(
      defaultPersonalVaultPath({
        platform: 'darwin',
        homedir: home,
        env: {},
      }),
    ).toBe(path.join(home, '.kmind'));
  });

  it('given linux with XDG_DATA_HOME when default then uses XDG/kmind', () => {
    const xdg = path.join(dirSafe(), 'xdg');
    expect(
      defaultPersonalVaultPath({
        platform: 'linux',
        homedir: path.join(dirSafe(), 'home'),
        env: { XDG_DATA_HOME: xdg },
      }),
    ).toBe(path.join(xdg, 'kmind'));
  });

  it('given linux without XDG when default then uses ~/.local/share/kmind', () => {
    const home = path.join(dirSafe(), 'home');
    expect(
      defaultPersonalVaultPath({
        platform: 'linux',
        homedir: home,
        env: {},
      }),
    ).toBe(path.join(home, '.local', 'share', 'kmind'));
  });

  it('given win32 with LOCALAPPDATA when default then uses LOCALAPPDATA/kmind', () => {
    const local = path.join(dirSafe(), 'AppData', 'Local');
    expect(
      defaultPersonalVaultPath({
        platform: 'win32',
        homedir: path.join(dirSafe(), 'home'),
        env: { LOCALAPPDATA: local },
      }),
    ).toBe(path.join(local, 'kmind'));
  });

  it('given KMIND_PERSONAL_VAULT when default then overrides OS path', () => {
    const custom = path.join(dirSafe(), 'custom-personal');
    expect(
      defaultPersonalVaultPath({
        platform: 'darwin',
        homedir: path.join(dirSafe(), 'home'),
        env: { KMIND_PERSONAL_VAULT: custom },
      }),
    ).toBe(path.resolve(custom));
  });
});

describe('resolvePersonalVaultRoot', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-personal-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('given legacy ~/.kmind config and empty preferred when linux then keeps legacy', async () => {
    const home = path.join(dir, 'home');
    const legacy = path.join(home, '.kmind');
    mkdirSync(legacy, { recursive: true });
    writeFileSync(path.join(legacy, 'config.yaml'), 'version: 0.1.0\nvaultPath: x\n', 'utf8');
    const xdg = path.join(dir, 'xdg');

    const root = await resolvePersonalVaultRoot({
      platform: 'linux',
      homedir: home,
      env: { XDG_DATA_HOME: xdg },
    });

    expect(root).toBe(legacy);
  });
});

function dirSafe(): string {
  return path.join(tmpdir(), 'kmind-path-fixture');
}

// silence unused os import if tree-shaken differently
void os;
