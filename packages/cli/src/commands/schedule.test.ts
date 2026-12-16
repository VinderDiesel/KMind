import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  mkdirSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createAssetTypeRegistry,
  createVault,
  loadScheduleState,
  SqliteStore,
  OntologyRegistry,
  OntologyEvolver,
  loadOntology,
} from '@kmind/core';
import { KMindError } from '@kmind/shared';
import type { AppContext } from '../context.js';
import {
  cmdScheduleList,
  cmdScheduleSet,
  cmdScheduleUnset,
  executeScheduleRun,
  runVaultScheduleTick,
} from './schedule.js';

function goodLines(count = 4): string[] {
  const roles = ['user', 'assistant'];
  return Array.from({ length: count }, (_, i) =>
    JSON.stringify({
      role: roles[i % 2],
      content: `sched line ${i}`,
      timestamp: new Date(
        Date.parse('2026-10-20T00:00:00.000Z') + i * 1000,
      ).toISOString(),
    }),
  );
}

describe('schedule commands', () => {
  let dir: string;
  let home: string;
  let ctx: AppContext;

  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-sched-cli-'));
    home = path.join(dir, 'home');
    const vault = createVault(path.join(dir, 'vault'));
    await vault.init();
    const store = new SqliteStore(vault.indexPath);
    await store.migrate();
    const registry = new OntologyRegistry();
    registry.load(await loadOntology(vault.ontologyDir));
    const evolver = new OntologyEvolver(vault.ontologyDir, registry);
    const assetTypes = await createAssetTypeRegistry(vault.assetTypesDir);

    // Fake home carrying the builtin cursor descriptor's session layout.
    const projectsDir = path.join(home, '.cursor', 'projects', 'proj1');
    mkdirSync(projectsDir, { recursive: true });
    writeFileSync(
      path.join(projectsDir, 's1.jsonl'),
      `${goodLines().join('\n')}\n`,
    );

    ctx = {
      vault,
      store,
      registry,
      evolver,
      assetTypes,
      json: true,
      vaultScope: 'project',
    };
  });

  afterEach(() => {
    ctx.store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('given valid cron when set then persists under config.platforms', async () => {
    await cmdScheduleSet(ctx, 'cursor', '0 */6 * * *');
    const cfg = await ctx.vault.getConfig();
    expect(cfg.platforms.cursor?.schedule).toBe('0 */6 * * *');
  });

  it('given invalid cron when set then throws', async () => {
    await expect(cmdScheduleSet(ctx, 'cursor', 'not-a-cron')).rejects.toThrow(
      KMindError,
    );
  });

  it('given unknown platform id when set then throws', async () => {
    await expect(
      cmdScheduleSet(ctx, 'nope', '0 2 * * *'),
    ).rejects.toThrow(/Unknown platform/);
  });

  it('given set then unset when read then schedule gone', async () => {
    await cmdScheduleSet(ctx, 'cursor', '0 2 * * *');
    await cmdScheduleUnset(ctx, 'cursor');
    const cfg = await ctx.vault.getConfig();
    expect(cfg.platforms.cursor?.schedule).toBeUndefined();
  });

  it('given legacy adapters key when list then migrated to platforms once', async () => {
    appendFileSync(
      ctx.vault.configPath,
      'adapters:\n  cursor:\n    enabled: true\n    schedule: 0 2 * * *\n    config: {}\n',
      'utf8',
    );
    await cmdScheduleList(ctx);
    const cfg = await ctx.vault.getConfig();
    expect(cfg.platforms.cursor?.schedule).toBe('0 2 * * *');
    const raw = readFileSync(ctx.vault.configPath, 'utf8');
    expect(raw).not.toMatch(/^adapters:/m);
  });

  it('given force run when execute then ingests descriptor sessions and updates state', async () => {
    await cmdScheduleSet(ctx, 'cursor', '0 2 * * *');
    const payload = await executeScheduleRun(ctx, {
      platform: 'cursor',
      force: true,
      homedir: home,
    });
    expect(payload.ran).toHaveLength(1);
    expect(payload.ran[0]?.platform).toBe('cursor');
    expect(payload.ran[0]?.ok).toBe(true);
    expect(payload.ran[0]?.result?.captured).toBe(1);
    const state = await loadScheduleState(ctx.vault);
    expect(state.runs.cursor?.lastOk).toBe(true);
    expect(state.runs.cursor?.lastSlot).toBeTruthy();
  });

  it('given ingest enabled and matching cron when tick then writes ingest run state', async () => {
    const cfg = await ctx.vault.getConfig();
    cfg.ingest = {
      enabled: true,
      policy: 'draft',
      schedule: '* * * * *',
      minMessages: 1,
      maxPerRun: 20,
      sources: [
        { platform: 'fake', glob: '~/fake/**/*.jsonl', format: 'plain-jsonl' },
      ],
      autoReview: {
        enabled: false,
        rubric: '',
        minConfidence: 0.7,
        requireQualityGate: true,
        allowRuleFallback: false,
        llmReview: true,
        promoteTo: 'reviewed',
      },
    };
    await ctx.vault.saveConfig(cfg);
    // Point source glob at a real readable dir so tick does not throw on scan
    mkdirSync(path.join(dir, 'fake'), { recursive: true });

    await runVaultScheduleTick(ctx, ['ingest']);
    const state = await loadScheduleState(ctx.vault);
    expect(state.runs.__ingest__).toBeDefined();
    expect(state.runs.__ingest__?.lastOk).toBe(true);
  });

  it('given ingest disabled when tick then no ingest run state written', async () => {
    const cfg = await ctx.vault.getConfig();
    cfg.ingest.enabled = false;
    await ctx.vault.saveConfig(cfg);
    await runVaultScheduleTick(ctx, ['ingest']);
    const state = await loadScheduleState(ctx.vault);
    expect(state.runs.__ingest__).toBeUndefined();
  });

  it('given --daemon when start via CLI then prints pid and process stays alive', async () => {
    const cli = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../dist/index.js',
    );
    const vaultPath = ctx.vault.root;
    const started = spawnSync(
      process.execPath,
      [cli, '--vault', vaultPath, 'schedule', 'start', '--daemon'],
      { encoding: 'utf8' },
    );
    expect(started.status).toBe(0);
    const pid = Number(started.stdout.trim().split('\n').pop());
    expect(Number.isInteger(pid) && pid > 0).toBe(true);
    process.kill(pid, 0);
    const stopped = spawnSync(
      process.execPath,
      [cli, '--vault', vaultPath, '--json', 'schedule', 'stop'],
      { encoding: 'utf8' },
    );
    expect(stopped.status).toBe(0);
    await new Promise((r) => setTimeout(r, 300));
  });
});
