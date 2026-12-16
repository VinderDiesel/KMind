import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createVault, loadScheduleRegistry } from '@kmind/core';
import type { AppContext } from '../context.js';
import { cmdPluginDoctor, cmdPluginInstall, cmdPluginList } from './plugin.js';

describe('cmdPlugin*', () => {
  let home: string;
  let log: string[];

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-plugin-cli-'));
    log = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      log.push(String(chunk));
      return true;
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(home, { recursive: true, force: true });
  });

  function fakeCtx(): AppContext {
    return {
      json: true,
      vault: { root: path.join(home, '.kmind') },
      store: { close: () => undefined },
    } as unknown as AppContext;
  }

  it('given list when called then prints platform rows', async () => {
    await cmdPluginList(fakeCtx(), { homedir: home });
    const payload = JSON.parse(log.join('')) as Array<{ id: string }>;
    expect(payload.map((r) => r.id).sort()).toEqual([
      'claude-code',
      'codex',
      'cursor',
      'deepseek-harness',
      'hermes',
      'kiro',
      'magpie',
      'multica',
      'openclaw',
      'orca',
      'qoder',
      'qoder-cn',
      'trae',
      'trae-cn',
    ]);
  });

  it('given install when called then merges descriptor sessions into config.ingest.sources', async () => {
    await fs.mkdir(path.join(home, '.openclaw'), { recursive: true });
    const ctx = fakeCtx();
    const vault = createVault(path.join(home, '.kmind'));
    await vault.init();
    (ctx as { vault: unknown }).vault = vault;
    await cmdPluginInstall(ctx, 'openclaw', {
      homedir: home,
      skipSkills: true,
      force: true,
    });
    const cfg = await vault.getConfig();
    expect(cfg.ingest.sources.some((s) => s.platform === 'openclaw')).toBe(
      true,
    );
    expect(cfg.ingest.sources[0]!.glob).toContain('openclaw');

    // Idempotent: re-install does not duplicate.
    await cmdPluginInstall(ctx, 'openclaw', {
      homedir: home,
      skipSkills: true,
      force: true,
    });
    const cfg2 = await vault.getConfig();
    expect(
      cfg2.ingest.sources.filter((s) => s.platform === 'openclaw'),
    ).toHaveLength(1);
  });

  it('given install when called then enables ingest and registers the schedule job', async () => {
    await fs.mkdir(path.join(home, '.dsh', 'profiles', 'desktop'), {
      recursive: true,
    });
    const vault = createVault(path.join(home, '.kmind'));
    await vault.init();
    const ctx = fakeCtx();
    (ctx as { vault: unknown }).vault = vault;
    await cmdPluginInstall(ctx, 'deepseek-harness', {
      homedir: home,
      skipSkills: true,
      force: true,
    });

    const cfg = await vault.getConfig();
    expect(cfg.ingest.enabled).toBe(true);
    expect(
      cfg.ingest.sources.some((s) => s.platform === 'deepseek-harness'),
    ).toBe(true);

    const registry = await loadScheduleRegistry({ homedir: home });
    expect(
      registry.entries.some((e) => e.jobs.includes('ingest')),
    ).toBe(true);

    const payload = JSON.parse(log.join('')) as {
      autoOrganize: { ingestEnabled: boolean; scheduleJobs: string[] };
    };
    expect(payload.autoOrganize.ingestEnabled).toBe(true);
    expect(payload.autoOrganize.scheduleJobs).toEqual(['ingest']);
  });

  it('given config save fails when install then ledger rolled back with recovery hint', async () => {
    await fs.mkdir(path.join(home, '.openclaw'), { recursive: true });
    const vault = createVault(path.join(home, '.kmind'));
    await vault.init();
    const ctx = fakeCtx();
    (ctx as { vault: unknown }).vault = vault;
    // Break saveConfig to simulate unreadable config.yaml
    vi.spyOn(vault, 'saveConfig').mockRejectedValue(
      new Error('EACCES: config.yaml unwritable'),
    );
    // fail() writes stderr + process.exit; capture both
    const errChunks: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      errChunks.push(String(chunk));
      return true;
    });
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('exit');
    }) as never);
    try {
      await cmdPluginInstall(ctx, 'openclaw', {
        homedir: home,
        skipSkills: true,
        force: true,
      });
    } catch {
      /* expected process.exit throw */
    }
    expect(exitSpy).toHaveBeenCalled();
    // Ledger must be rolled back so a retry starts clean
    const { loadPluginLedger } = await import('@kmind/core');
    const ledger = await loadPluginLedger({ homedir: home });
    expect(ledger.installed.openclaw).toBeUndefined();
    expect(errChunks.join('')).toMatch(/plugin install|回滚|config\.yaml/i);
  });

  it('given install dry-run when called then does not write mcp.json', async () => {
    await fs.mkdir(path.join(home, '.openclaw'), { recursive: true });
    await cmdPluginInstall(fakeCtx(), 'openclaw', {
      homedir: home,
      dryRun: true,
      skipSkills: true,
      force: true,
    });
    await expect(
      fs.access(path.join(home, '.openclaw', 'mcp.json')),
    ).rejects.toThrow();
    const payload = JSON.parse(log.join('')) as { dryRun: boolean };
    expect(payload.dryRun).toBe(true);
  });

  it('given install then doctor when called then installed true', async () => {
    await fs.mkdir(path.join(home, '.openclaw'), { recursive: true });
    const vault = createVault(path.join(home, '.kmind'));
    await vault.init();
    const ctx = fakeCtx();
    (ctx as { vault: unknown }).vault = vault;
    await cmdPluginInstall(ctx, 'openclaw', {
      homedir: home,
      skipSkills: true,
      force: true,
    });
    log.length = 0;
    await cmdPluginDoctor(ctx, 'openclaw', { homedir: home, noRoundtrip: true });
    const report = JSON.parse(log.join('')) as {
      installed: boolean;
      id: string;
    };
    expect(report.id).toBe('openclaw');
    expect(report.installed).toBe(true);
  });
});
