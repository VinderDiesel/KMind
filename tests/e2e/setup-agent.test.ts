import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// No verify / round-trip subprocesses in this matrix.
vi.mock('node:child_process', () => ({
  execFile: vi.fn(
    (_bin: string, _args: string[], _opts: unknown, cb?: (e?: Error) => void) =>
      cb?.(new Error('verify command disabled in e2e')),
  ),
  spawn: vi.fn(),
  spawnSync: vi.fn(() => ({ status: 1, stdout: '', stderr: '' })),
}));

import { createVault, loadPluginLedger } from '../../packages/core/src/index.js';
import type { AppContext } from '../../packages/cli/src/context.js';
import { cmdSetupAgent } from '../../packages/cli/src/commands/setup-agent.js';
import { cmdPluginUninstall } from '../../packages/cli/src/commands/plugin.js';

interface SetupOutput {
  dryRun: boolean;
  repoRoot: string;
  platforms: Array<{
    id: string;
    installed: boolean;
    mcpTargets: Array<{ targetPath: string; wrote: boolean }>;
    rules: Array<{ path: string; action: string }>;
    doctorOk: boolean;
  }>;
}

describe('e2e kmind setup agent (trae, project-level + rules injection)', () => {
  let home: string;
  let repo: string;
  let prevHome: string | undefined;
  let log: string[];
  let errLog: string[];
  let ctx: AppContext;

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-setup-home-'));
    repo = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-setup-repo-'));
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

  it('given dry-run when setup agent trae then nothing written', async () => {
    const out = await runJson<SetupOutput>(() =>
      cmdSetupAgent(ctx, {
        ids: ['trae'],
        dryRun: true,
        projectPath: repo,
        noRoundtrip: true,
        homedir: home,
        force: true,
      }),
    );
    expect(out.dryRun).toBe(true);
    expect(out.platforms[0]!.mcpTargets).toHaveLength(2);
    await expect(fs.access(path.join(repo, '.trae'))).rejects.toThrow();
    await expect(fs.access(path.join(repo, 'AGENTS.md'))).rejects.toThrow();
  });

  it('given trae when setup agent then mcp + rules written and ledger records sections', async () => {
    await fs.writeFile(path.join(repo, 'AGENTS.md'), '# Team rules\n', 'utf8');
    const out = await runJson<SetupOutput>(() =>
      cmdSetupAgent(ctx, {
        ids: ['trae'],
        projectPath: repo,
        noRoundtrip: true,
        homedir: home,
        force: true,
      }),
    );
    const p = out.platforms[0]!;
    expect(p.installed).toBe(true);
    expect(p.mcpTargets).toHaveLength(2);

    const project = JSON.parse(
      await fs.readFile(path.join(repo, '.trae', 'mcp.json'), 'utf8'),
    ) as { mcpServers: Record<string, unknown> };
    expect(project.mcpServers.kmind).toBeDefined();

    const agents = await fs.readFile(path.join(repo, 'AGENTS.md'), 'utf8');
    expect(agents).toContain('# Team rules');
    expect(agents).toContain('kmind:agent-protocol:start');
    const claude = await fs.readFile(path.join(repo, 'CLAUDE.md'), 'utf8');
    expect(claude).toContain('kmind:agent-protocol:start');

    const ledger = await loadPluginLedger({ homedir: home });
    const files = ledger.installed.trae!.files;
    expect(
      files.some((f) =>
        f.keysWritten.includes('section:kmind:agent-protocol'),
      ),
    ).toBe(true);
  });

  it('given setup installed when uninstall then mcp keys and rule sections removed', async () => {
    await fs.writeFile(path.join(repo, 'AGENTS.md'), '# Team rules\n', 'utf8');
    await runJson<SetupOutput>(() =>
      cmdSetupAgent(ctx, {
        ids: ['trae'],
        projectPath: repo,
        noRoundtrip: true,
        homedir: home,
        force: true,
      }),
    );
    await runJson(() => cmdPluginUninstall(ctx, 'trae', { homedir: home }));

    const agents = await fs.readFile(path.join(repo, 'AGENTS.md'), 'utf8');
    expect(agents).toContain('# Team rules');
    expect(agents).not.toContain('kmind:agent-protocol');

    const project = JSON.parse(
      await fs.readFile(path.join(repo, '.trae', 'mcp.json'), 'utf8'),
    ) as { mcpServers: Record<string, unknown> };
    expect(project.mcpServers.kmind).toBeUndefined();
  });
});
