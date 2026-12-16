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
  pluginLedgerPath,
} from '../../packages/core/src/index.js';
import type { AppContext } from '../../packages/cli/src/context.js';
import {
  cmdPluginDoctor,
  cmdPluginInstall,
  cmdPluginUninstall,
} from '../../packages/cli/src/commands/plugin.js';

const PLATFORM_IDS = [
  'deepseek-harness',
  'hermes',
  'magpie',
  'multica',
  'openclaw',
  'orca',
] as const;

const REAL_HOME = os.homedir();

interface InstallOutput {
  id: string;
  installed: boolean;
  dryRun: boolean;
  mcp: { targetPath: string; wrote: boolean } | null;
  skillsDirs: string[];
}

interface DoctorOutput {
  id: string;
  installed: boolean;
  detected: boolean;
  ok: boolean;
  checks: Array<{ code: string; ok: boolean; message: string }>;
}

interface UninstallOutput {
  id: string;
  dryRun: boolean;
  removedKeys: string[][];
  removedSkillDirs: string[];
  preservedOthers: boolean;
}

describe('e2e plugin matrix (6 platforms, HOME isolated)', () => {
  let home: string;
  let prevHome: string | undefined;
  let log: string[];
  let errLog: string[];
  let ctx: AppContext;

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-plugin-matrix-'));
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

  it('given 6 platforms when install --dry-run then nothing written and doctor reports not_installed', async () => {
    const realLedgerBefore = await snapshotFile(
      pluginLedgerPath({ homedir: REAL_HOME }),
    );
    const treeBefore = await snapshotTree(home);

    for (const id of PLATFORM_IDS) {
      const out = await runJson<InstallOutput>(() =>
        cmdPluginInstall(ctx, id, { dryRun: true }),
      );
      expect(out.id).toBe(id);
      expect(out.dryRun).toBe(true);
      expect(out.installed).toBe(false);

      const report = await runJson<DoctorOutput>(() =>
        cmdPluginDoctor(ctx, id, { noRoundtrip: true }),
      );
      expect(report.id).toBe(id);
      expect(report.installed).toBe(false);
      expect(report.checks.some((c) => c.code === 'not_installed')).toBe(true);
    }

    // Dry-run writes no config, no skills, no ledger (HOME resolves via env).
    expect(await snapshotTree(home)).toEqual(treeBefore);
    const ledger = await loadPluginLedger();
    expect(ledger.installed).toEqual({});
    expect(await snapshotFile(pluginLedgerPath({ homedir: REAL_HOME }))).toBe(
      realLedgerBefore,
    );
  });

  it('given 6 platforms when installed then ledger stays under HOME and doctor is clean', async () => {
    const realLedgerBefore = await snapshotFile(
      pluginLedgerPath({ homedir: REAL_HOME }),
    );

    for (const id of PLATFORM_IDS) {
      const out = await runJson<InstallOutput>(() => cmdPluginInstall(ctx, id));
      expect(out.id).toBe(id);
      expect(out.installed).toBe(true);
      expect(out.dryRun).toBe(false);

      const report = await runJson<DoctorOutput>(() =>
        cmdPluginDoctor(ctx, id, { noRoundtrip: true }),
      );
      expect(report.installed).toBe(true);
      expect(report.detected).toBe(true);
      expect(report.checks.some((c) => c.code === 'platform_drift')).toBe(false);
      expect(report.checks.some((c) => c.code === 'config_missing_key')).toBe(
        false,
      );
      expect(report.checks.some((c) => c.code === 'sessions_unreadable')).toBe(
        false,
      );
      expect(report.ok).toBe(true);
    }

    const ledger = await loadPluginLedger();
    expect(Object.keys(ledger.installed).sort()).toEqual(
      [...PLATFORM_IDS].sort(),
    );
    for (const id of PLATFORM_IDS) {
      const entry = ledger.installed[id]!;
      for (const f of entry.files) {
        expect(f.path.startsWith(home + path.sep)).toBe(true);
        await expect(fs.access(f.path)).resolves.toBeUndefined();
      }
      for (const dir of entry.skillsDirs) {
        expect(dir.startsWith(home + path.sep)).toBe(true);
      }
    }

    // Ledger records exactly which keys KMind wrote per install form.
    expect(ledger.installed.openclaw!.files[0]!.keysWritten).toEqual([
      'mcpServers',
      'kmind',
    ]);
    expect(ledger.installed.hermes!.files[0]!.keysWritten).toEqual([
      'mcp_servers',
      'kmind',
    ]);
    expect(
      ledger.installed['deepseek-harness']!.files[0]!.keysWritten,
    ).toEqual(['id:mcp-kmind']);
    expect(ledger.installed.magpie!.files).toEqual([]);
    expect(ledger.installed.multica!.files).toEqual([]);
    expect(ledger.installed.orca!.files).toEqual([]);

    // Config-inject merges keep foreign entries untouched.
    const oc = JSON.parse(
      await fs.readFile(path.join(home, '.openclaw', 'mcp.json'), 'utf8'),
    ) as { mcpServers: Record<string, unknown> };
    expect(oc.mcpServers.other).toBeDefined();
    expect(oc.mcpServers.kmind).toBeDefined();

    const hermesRaw = await fs.readFile(
      path.join(home, '.hermes', 'config.yaml'),
      'utf8',
    );
    expect(hermesRaw).toContain('existing');
    expect(hermesRaw).toContain('kmind');

    const dshRaw = await fs.readFile(
      path.join(home, '.dsh', 'profiles', 'desktop', 'cordis.patch.yml'),
      'utf8',
    );
    expect(dshRaw).toContain('# keep comment');
    expect(dshRaw).toContain('id: other-plugin');
    expect(dshRaw).toContain('id: mcp-kmind');

    // Skills copied under HOME for platforms declaring a skills dir.
    await expect(
      fs.access(
        path.join(home, '.openclaw', 'skills', 'kmind-capture', 'SKILL.md'),
      ),
    ).resolves.toBeUndefined();
    await expect(
      fs.access(path.join(home, '.hermes', 'skills', 'kmind-memory', 'SKILL.md')),
    ).resolves.toBeUndefined();

    // Gateway / sidecar-only platforms never write a local MCP file.
    for (const rel of [
      '.magpie/mcp.json',
      '.multica/mcp.json',
      'Library/Application Support/Orca/mcp.json',
    ]) {
      await expect(fs.access(path.join(home, rel))).rejects.toThrow();
    }

    // Nothing leaked into the real user home.
    expect(await snapshotFile(pluginLedgerPath({ homedir: REAL_HOME }))).toBe(
      realLedgerBefore,
    );
  });

  it('given installed matrix when uninstalled then only kmind keys removed and foreign entries preserved', async () => {
    for (const id of PLATFORM_IDS) {
      await runJson<InstallOutput>(() => cmdPluginInstall(ctx, id));
    }

    const remaining = new Set<string>(PLATFORM_IDS);
    for (const id of PLATFORM_IDS) {
      const out = await runJson<UninstallOutput>(() =>
        cmdPluginUninstall(ctx, id),
      );
      expect(out.id).toBe(id);
      expect(out.preservedOthers).toBe(true);
      remaining.delete(id);
      const ledger = await loadPluginLedger();
      expect(Object.keys(ledger.installed).sort()).toEqual(
        [...remaining].sort(),
      );
    }

    // openclaw: foreign server + foreign skill preserved, kmind removed.
    const oc = JSON.parse(
      await fs.readFile(path.join(home, '.openclaw', 'mcp.json'), 'utf8'),
    ) as { mcpServers: Record<string, unknown> };
    expect(oc.mcpServers.other).toEqual({ command: 'echo', args: ['other'] });
    expect(oc.mcpServers.kmind).toBeUndefined();
    expect(await fs.readdir(path.join(home, '.openclaw', 'skills'))).toEqual([
      'other-skill',
    ]);

    // hermes: existing server kept, skills filtered to non-kmind.
    const hermesRaw = await fs.readFile(
      path.join(home, '.hermes', 'config.yaml'),
      'utf8',
    );
    expect(hermesRaw).toContain('existing');
    expect(hermesRaw).not.toContain('kmind');
    expect(await fs.readdir(path.join(home, '.hermes', 'skills'))).toEqual([
      'keep-skill',
    ]);

    // dsh: only the mcp-kmind cordis entry removed; other entry + comment kept.
    const dshRaw = await fs.readFile(
      path.join(home, '.dsh', 'profiles', 'desktop', 'cordis.patch.yml'),
      'utf8',
    );
    expect(dshRaw).toContain('# keep comment');
    expect(dshRaw).toContain('id: other-plugin');
    expect(dshRaw).not.toContain('mcp-kmind');

    // gateway / sidecar-only still wrote nothing during install/uninstall.
    for (const rel of [
      '.magpie/mcp.json',
      '.multica/mcp.json',
      'Library/Application Support/Orca/mcp.json',
    ]) {
      await expect(fs.access(path.join(home, rel))).rejects.toThrow();
    }

    // Ledger is empty and doctor reports not_installed.
    expect((await loadPluginLedger()).installed).toEqual({});
    const report = await runJson<DoctorOutput>(() =>
      cmdPluginDoctor(ctx, 'openclaw', { noRoundtrip: true }),
    );
    expect(report.installed).toBe(false);
    expect(report.checks.some((c) => c.code === 'not_installed')).toBe(true);
  });
});

async function seedFixtures(home: string): Promise<void> {
  // openclaw: foreign mcp server + foreign skill + sessions parent.
  await fs.mkdir(path.join(home, '.openclaw', 'skills', 'other-skill'), {
    recursive: true,
  });
  await fs.writeFile(
    path.join(home, '.openclaw', 'skills', 'other-skill', 'SKILL.md'),
    '# other skill\n',
    'utf8',
  );
  await fs.writeFile(
    path.join(home, '.openclaw', 'mcp.json'),
    `${JSON.stringify(
      { mcpServers: { other: { command: 'echo', args: ['other'] } } },
      null,
      2,
    )}\n`,
    'utf8',
  );
  await fs.mkdir(path.join(home, '.local', 'state', 'openclaw'), {
    recursive: true,
  });

  // hermes: foreign yaml server + foreign skill + sessions dir.
  await fs.mkdir(path.join(home, '.hermes', 'skills', 'keep-skill'), {
    recursive: true,
  });
  await fs.writeFile(
    path.join(home, '.hermes', 'skills', 'keep-skill', 'SKILL.md'),
    '# keep skill\n',
    'utf8',
  );
  await fs.writeFile(
    path.join(home, '.hermes', 'config.yaml'),
    'mcp_servers:\n  existing:\n    url: http://existing.local/mcp\n',
    'utf8',
  );
  await fs.mkdir(path.join(home, '.hermes', 'sessions'), { recursive: true });

  // deepseek-harness: existing cordis patch array entry + sessions dir.
  await fs.mkdir(path.join(home, '.dsh', 'profiles', 'desktop'), {
    recursive: true,
  });
  await fs.writeFile(
    path.join(home, '.dsh', 'profiles', 'desktop', 'cordis.patch.yml'),
    '# keep comment\n- id: other-plugin\n  name: some-plugin\n  config:\n    foo: 1\n',
    'utf8',
  );
  await fs.mkdir(path.join(home, '.dsh', 'sessions'), { recursive: true });

  // gateway / sidecar-only: parent dirs only (detect via path presence).
  await fs.mkdir(path.join(home, '.magpie'), { recursive: true });
  await fs.mkdir(path.join(home, '.multica'), { recursive: true });
  await fs.mkdir(
    path.join(home, 'Library', 'Application Support', 'Orca', 'terminal-history'),
    { recursive: true },
  );
}

async function snapshotFile(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

async function snapshotTree(root: string): Promise<Array<[string, string]>> {
  const out: Array<[string, string]> = [];
  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        await walk(full);
      } else {
        const buf = await fs.readFile(full);
        out.push([
          path.relative(root, full),
          `${buf.length}:${buf.toString('base64')}`,
        ]);
      }
    }
  }
  await walk(root);
  return out;
}
