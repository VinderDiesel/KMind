import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Platform verify.command subprocesses must never run inside the matrix.
vi.mock('node:child_process', () => ({
  execFile: vi.fn(
    (_bin: string, _args: string[], _opts: unknown, cb?: (e?: Error) => void) =>
      cb?.(new Error('verify command disabled in e2e')),
  ),
  spawn: vi.fn(),
  spawnSync: vi.fn(() => ({ status: 1, stdout: '', stderr: '' })),
}));

import {
  createVault,
  loadPluginLedger,
} from '../../packages/core/src/index.js';
import type { AppContext } from '../../packages/cli/src/context.js';
import {
  cmdPluginDoctor,
  cmdPluginInstall,
  cmdPluginUninstall,
} from '../../packages/cli/src/commands/plugin.js';

interface InstallOutput {
  id: string;
  installed: boolean;
  mcp: { targetPath: string; wrote: boolean } | null;
  mcpTargets: Array<{ targetPath: string; wrote: boolean }>;
  skillsDirs: string[];
}

interface DoctorOutput {
  id: string;
  installed: boolean;
  ok: boolean;
  checks: Array<{ code: string; ok: boolean; message: string }>;
}

describe('e2e plugin matrix — mainstream coding agents (6 platforms, HOME isolated)', () => {
  let home: string;
  let repo: string;
  let prevHome: string | undefined;
  let log: string[];
  let errLog: string[];
  let ctx: AppContext;

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-plugin-agents-'));
    repo = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-repo-agents-'));
    prevHome = process.env.HOME;
    process.env.HOME = home;
    log = [];
    errLog = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      log.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      errLog.push(String(chunk));
      return true;
    });
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code})`);
    }) as never);

    const vault = createVault(path.join(home, '.kmind'));
    await vault.init();
    ctx = {
      json: true,
      vault,
      store: { close: () => undefined },
    } as unknown as AppContext;

    await seedFixtures(home);
  });

  afterEach(async () => {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    vi.restoreAllMocks();
    await fs.rm(home, { recursive: true, force: true });
    await fs.rm(repo, { recursive: true, force: true });
  });

  async function runJson<T>(fn: () => Promise<void>): Promise<T> {
    log.length = 0;
    errLog.length = 0;
    try {
      await fn();
    } catch (err) {
      throw new Error(
        `CLI failed: ${errLog.join('').trim() || (err as Error).message}`,
      );
    }
    return JSON.parse(log.join('')) as T;
  }

  it('given cursor+qoder+kiro when install then global json merges keep foreign servers', async () => {
    for (const id of ['cursor', 'qoder', 'kiro']) {
      const out = await runJson<InstallOutput>(() =>
        cmdPluginInstall(ctx, id, { force: true }),
      );
      expect(out.installed).toBe(true);
    }

    const cursor = JSON.parse(
      await fs.readFile(path.join(home, '.cursor', 'mcp.json'), 'utf8'),
    ) as { mcpServers: Record<string, unknown> };
    expect(cursor.mcpServers.kmind).toBeDefined();
    expect(cursor.mcpServers.foreign).toBeDefined();

    const report = await runJson<DoctorOutput>(() =>
      cmdPluginDoctor(ctx, 'qoder', { noRoundtrip: true }),
    );
    expect(report.installed).toBe(true);
    expect(report.checks.some((c) => c.code === 'config_missing_key')).toBe(
      false,
    );
  });

  it('given codex toml with comments when install+uninstall then only kmind section changes', async () => {
    await runJson<InstallOutput>(() =>
      cmdPluginInstall(ctx, 'codex', { force: true }),
    );
    const cfg = path.join(home, '.codex', 'config.toml');
    const after = await fs.readFile(cfg, 'utf8');
    expect(after).toContain('# keep comment');
    expect(after).toContain('[mcp_servers.other]');
    expect(after).toContain('[mcp_servers.kmind]');

    await runJson(() => cmdPluginUninstall(ctx, 'codex', {}));
    const final = await fs.readFile(cfg, 'utf8');
    expect(final).toContain('# keep comment');
    expect(final).toContain('[mcp_servers.other]');
    expect(final).not.toContain('[mcp_servers.kmind]');
  });

  it('given trae when install with project path then global + project written and ledger has both', async () => {
    const out = await runJson<InstallOutput>(() =>
      cmdPluginInstall(ctx, 'trae', { force: true, projectPath: repo }),
    );
    expect(out.mcpTargets).toHaveLength(2);

    const ledger = await loadPluginLedger();
    expect(ledger.installed.trae?.files).toHaveLength(2);

    const project = JSON.parse(
      await fs.readFile(path.join(repo, '.trae', 'mcp.json'), 'utf8'),
    ) as { mcpServers: Record<string, unknown> };
    expect(project.mcpServers.kmind).toBeDefined();

    const report = await runJson<DoctorOutput>(() =>
      cmdPluginDoctor(ctx, 'trae', { projectPath: repo, noRoundtrip: true }),
    );
    expect(report.ok).toBe(true);
  });

  it('given claude-code when install with project path then repo .mcp.json only', async () => {
    await fs.writeFile(
      path.join(repo, '.mcp.json'),
      `${JSON.stringify({ mcpServers: { foreign: { command: 'echo' } } }, null, 2)}\n`,
      'utf8',
    );
    const out = await runJson<InstallOutput>(() =>
      cmdPluginInstall(ctx, 'claude-code', {
        force: true,
        projectPath: repo,
        skipSkills: true,
      }),
    );
    expect(out.mcpTargets).toHaveLength(1);
    expect(out.mcpTargets[0]!.targetPath).toBe(path.join(repo, '.mcp.json'));

    await runJson(() => cmdPluginUninstall(ctx, 'claude-code', {}));
    const mcp = JSON.parse(
      await fs.readFile(path.join(repo, '.mcp.json'), 'utf8'),
    ) as { mcpServers: Record<string, unknown> };
    expect(mcp.mcpServers.kmind).toBeUndefined();
    expect(mcp.mcpServers.foreign).toBeDefined();
  });

  it('given installed agents matrix when uninstall all then ledger empties and foreign keys survive', async () => {
    const ids = ['cursor', 'qoder', 'codex', 'kiro', 'trae', 'claude-code'];
    for (const id of ids) {
      await runJson<InstallOutput>(() =>
        cmdPluginInstall(ctx, id, { force: true, projectPath: repo }),
      );
    }
    for (const id of ids) {
      await runJson(() => cmdPluginUninstall(ctx, id, {}));
    }
    const ledger = await loadPluginLedger();
    for (const id of ids) expect(ledger.installed[id]).toBeUndefined();

    const cursor = JSON.parse(
      await fs.readFile(path.join(home, '.cursor', 'mcp.json'), 'utf8'),
    ) as { mcpServers: Record<string, unknown> };
    expect(cursor.mcpServers.foreign).toBeDefined();
    expect(cursor.mcpServers.kmind).toBeUndefined();
  });
});

async function seedFixtures(home: string): Promise<void> {
  await fs.mkdir(path.join(home, '.cursor'), { recursive: true });
  await fs.writeFile(
    path.join(home, '.cursor', 'mcp.json'),
    `${JSON.stringify({ mcpServers: { foreign: { command: 'echo' } } }, null, 2)}\n`,
    'utf8',
  );
  await fs.mkdir(path.join(home, '.qoder'), { recursive: true });
  await fs.mkdir(path.join(home, '.kiro', 'settings'), { recursive: true });
  await fs.mkdir(path.join(home, '.trae-cn'), { recursive: true });

  await fs.mkdir(path.join(home, '.codex'), { recursive: true });
  await fs.writeFile(
    path.join(home, '.codex', 'config.toml'),
    '# keep comment\nmodel = "gpt-5"\n\n[mcp_servers.other]\ncommand = "echo"\n',
    'utf8',
  );
}
