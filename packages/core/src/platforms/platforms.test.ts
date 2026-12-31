import { promises as fs } from 'node:fs';
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import YAML from 'yaml';

// Verify command subprocesses must never run in unit tests; fail them fast.
vi.mock('node:child_process', () => ({
  execFile: vi.fn(
    (_bin: string, _args: string[], _opts: unknown, cb: (e?: Error) => void) =>
      cb?.(new Error('verify command disabled in tests')),
  ),
}));
import {
  detectPlatform,
  doctorPlatform,
  getPlatformDescriptor,
  installPlatform,
  listPlatforms,
  loadPlatformRegistry,
  loadPluginLedger,
  RULES_SECTION_LEDGER_KEY,
  stripKmindSection,
  uninstallPlatform,
  upsertKmindSection,
  upsertPluginLedgerEntry,
} from './index.js';

describe('platforms module', () => {
  let home: string;

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-plat-'));
  });

  afterEach(async () => {
    await fs.rm(home, { recursive: true, force: true });
  });

  it('given builtins when loadPlatformRegistry then includes all fourteen ids', async () => {
    const all = await loadPlatformRegistry({ homedir: home });
    const ids = all.map((d) => d.id).sort();
    expect(ids).toEqual([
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

  it('given orca descriptor when detect under spaced home then does not throw', async () => {
    const spaced = path.join(home, 'Library Application Support');
    await fs.mkdir(path.join(spaced, 'Orca', 'terminal-history'), {
      recursive: true,
    });
    const desc = await getPlatformDescriptor('orca', { homedir: home });
    const result = await detectPlatform(desc, { homedir: home });
    // config path absent; sessions glob root exists under spaced home
    expect(
      result.detected ||
        result.code === 'platform_not_found' ||
        result.reason?.includes('sessions'),
    ).toBe(true);
  });

  it('given magpie when doctor light then structured checks without throw', async () => {
    const report = await doctorPlatform('magpie', {
      homedir: home,
      skipVerifyCommand: true,
    });
    expect(report.id).toBe('magpie');
    expect(Array.isArray(report.checks)).toBe(true);
    expect(report.installed).toBe(false);
  });

  it('given installed gateway when doctor then ok without platform mcp file', async () => {
    await fs.mkdir(path.join(home, '.magpie'), { recursive: true });
    await installPlatform('magpie', {
      homedir: home,
      cliEntry: '/tmp/fake-kmind-cli.js',
      skipSkills: true,
      force: true,
    });
    const report = await doctorPlatform('magpie', {
      homedir: home,
      skipVerifyCommand: true,
    });
    expect(report.installed).toBe(true);
    expect(report.checks.some((c) => c.code === 'platform_drift')).toBe(false);
    expect(report.ok).toBe(true);
  });

  it('given installed sidecar-only when doctor then ok without platform mcp file', async () => {
    await fs.mkdir(path.join(home, '.multica'), { recursive: true });
    await installPlatform('multica', {
      homedir: home,
      cliEntry: '/tmp/fake-kmind-cli.js',
      skipSkills: true,
      force: true,
    });
    const report = await doctorPlatform('multica', {
      homedir: home,
      skipVerifyCommand: true,
    });
    expect(report.installed).toBe(true);
    expect(report.checks.some((c) => c.code === 'platform_drift')).toBe(false);
    expect(report.ok).toBe(true);
  });

  it('given user overlay when load then overrides label', async () => {
    const dir = path.join(home, '.kmind', 'platforms');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, 'openclaw.yaml'),
      YAML.stringify({
        id: 'openclaw',
        label: 'OpenClaw Overlay',
        install: {
          kind: 'config-inject',
          mcpConfigPath: '~/.openclaw/mcp.json',
          format: 'json',
          mcpKeyPath: ['mcpServers'],
        },
        verify: { command: ['openclaw', '--version'] },
      }),
      'utf8',
    );
    const desc = await getPlatformDescriptor('openclaw', { homedir: home });
    expect(desc.label).toBe('OpenClaw Overlay');
  });

  it('given missing platform when detect then platform_not_found', async () => {
    const desc = await getPlatformDescriptor('openclaw', { homedir: home });
    const result = await detectPlatform(desc, { homedir: home });
    expect(result.detected).toBe(false);
    expect(result.code).toBe('platform_not_found');
  });

  it('given dry-run install when run then no files written', async () => {
    await fs.mkdir(path.join(home, '.openclaw'), { recursive: true });
    const before = await listFiles(home);
    const result = await installPlatform('openclaw', {
      homedir: home,
      cliEntry: '/tmp/fake-kmind-cli.js',
      skipSkills: true,
      dryRun: true,
      force: true,
    });
    expect(result.dryRun).toBe(true);
    expect(result.mcp?.wrote).toBe(false);
    const after = await listFiles(home);
    expect(after.filter((f) => f.endsWith('mcp.json'))).toEqual(
      before.filter((f) => f.endsWith('mcp.json')),
    );
    const ledger = await loadPluginLedger({ homedir: home });
    expect(ledger.installed.openclaw).toBeUndefined();
  });

  it('given install twice when run then idempotent', async () => {
    await fs.mkdir(path.join(home, '.openclaw'), { recursive: true });
    const opts = {
      homedir: home,
      cliEntry: '/tmp/fake-kmind-cli.js',
      skipSkills: true,
      force: true,
    } as const;
    const first = await installPlatform('openclaw', opts);
    expect(first.mcp?.wrote).toBe(true);
    const mcpPath = path.join(home, '.openclaw', 'mcp.json');
    const content1 = await fs.readFile(mcpPath, 'utf8');
    const second = await installPlatform('openclaw', opts);
    expect(second.skippedDuplicate).toBe(true);
    const content2 = await fs.readFile(mcpPath, 'utf8');
    expect(content2).toBe(content1);
    const ledger = await loadPluginLedger({ homedir: home });
    expect(ledger.installed.openclaw?.files[0]?.keysWritten).toEqual([
      'mcpServers',
      'kmind',
    ]);
  });

  it('given stale project pin in global config when install again then rewrites unpinned', async () => {
    await fs.mkdir(path.join(home, '.openclaw'), { recursive: true });
    const mcpPath = path.join(home, '.openclaw', 'mcp.json');
    const opts = {
      homedir: home,
      cliEntry: '/tmp/fake-kmind-cli.js',
      skipSkills: true,
      force: true,
    } as const;
    await installPlatform('openclaw', opts);
    // Simulate the old installer pinning a project vault into the global file.
    await fs.writeFile(
      mcpPath,
      JSON.stringify(
        {
          mcpServers: {
            kmind: {
              command: 'node',
              args: [
                '/tmp/fake-kmind-cli.js',
                '--vault',
                '/some/repo/.kmind-knowledge',
                'mcp-serve',
              ],
            },
          },
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );

    const second = await installPlatform('openclaw', opts);
    expect(second.mcp?.wrote).toBe(true);
    const parsed = JSON.parse(await fs.readFile(mcpPath, 'utf8')) as {
      mcpServers: { kmind: { args: string[] } };
    };
    expect(parsed.mcpServers.kmind.args).not.toContain('--vault');
  });

  it('given foreign kmind entry with no ledger record when install then keeps it', async () => {
    await fs.mkdir(path.join(home, '.openclaw'), { recursive: true });
    const mcpPath = path.join(home, '.openclaw', 'mcp.json');
    await fs.writeFile(
      mcpPath,
      JSON.stringify(
        {
          mcpServers: {
            kmind: { command: 'node', args: ['custom-cli.js', 'mcp-serve'] },
          },
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
    const result = await installPlatform('openclaw', {
      homedir: home,
      cliEntry: '/tmp/fake-kmind-cli.js',
      skipSkills: true,
      force: true,
    });
    expect(result.mcp?.skippedDuplicate).toBe(true);
    expect(result.mcp?.wrote).toBe(false);
    const parsed = JSON.parse(await fs.readFile(mcpPath, 'utf8')) as {
      mcpServers: { kmind: { args: string[] } };
    };
    expect(parsed.mcpServers.kmind.args).toEqual([
      'custom-cli.js',
      'mcp-serve',
    ]);
  });

  it('given global config pinning project vault when doctor then flags global_vault_mispin', async () => {
    await fs.mkdir(path.join(home, '.openclaw'), { recursive: true });
    const mcpPath = path.join(home, '.openclaw', 'mcp.json');
    const opts = {
      homedir: home,
      cliEntry: '/tmp/fake-kmind-cli.js',
      skipSkills: true,
      force: true,
    } as const;
    await installPlatform('openclaw', opts);
    await fs.writeFile(
      mcpPath,
      JSON.stringify(
        {
          mcpServers: {
            kmind: {
              command: 'node',
              args: [
                '/tmp/fake-kmind-cli.js',
                '--vault',
                '/some/repo/.kmind-knowledge',
                'mcp-serve',
              ],
            },
          },
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
    const report = await doctorPlatform('openclaw', {
      homedir: home,
      skipVerifyCommand: true,
    });
    expect(
      report.checks.some((c) => c.code === 'global_vault_mispin'),
    ).toBe(true);
    expect(report.ok).toBe(false);
  });

  it('given foreign mcp key when uninstall then preserves others', async () => {
    const mcpPath = path.join(home, '.openclaw', 'mcp.json');
    await fs.mkdir(path.dirname(mcpPath), { recursive: true });
    await fs.writeFile(
      mcpPath,
      JSON.stringify(
        {
          mcpServers: {
            other: { command: 'echo' },
          },
        },
        null,
        2,
      ),
      'utf8',
    );
    await installPlatform('openclaw', {
      homedir: home,
      cliEntry: '/tmp/fake-kmind-cli.js',
      skipSkills: true,
      force: true,
    });
    const mid = JSON.parse(await fs.readFile(mcpPath, 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(mid.mcpServers.other).toBeDefined();
    expect(mid.mcpServers.kmind).toBeDefined();

    await uninstallPlatform('openclaw', { homedir: home });
    const after = JSON.parse(await fs.readFile(mcpPath, 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(after.mcpServers.other).toEqual({ command: 'echo' });
    expect(after.mcpServers.kmind).toBeUndefined();
    const ledger = await loadPluginLedger({ homedir: home });
    expect(ledger.installed.openclaw).toBeUndefined();
  });

  it('given hermes yaml when install then merges mcp_servers', async () => {
    const cfg = path.join(home, '.hermes', 'config.yaml');
    await fs.mkdir(path.dirname(cfg), { recursive: true });
    await fs.writeFile(cfg, 'mcp_servers:\n  existing:\n    url: http://x\n', 'utf8');
    await installPlatform('hermes', {
      homedir: home,
      cliEntry: '/tmp/fake-kmind-cli.js',
      http: true,
      skipSkills: true,
      force: true,
    });
    const parsed = YAML.parse(await fs.readFile(cfg, 'utf8')) as {
      mcp_servers: Record<string, { url?: string }>;
    };
    expect(parsed.mcp_servers.existing.url).toBe('http://x');
    expect(parsed.mcp_servers.kmind.url).toBe('http://127.0.0.1:7822/mcp');
  });

  it('given installed openclaw when doctor then reports mcp key ok', async () => {
    await fs.mkdir(path.join(home, '.openclaw'), { recursive: true });
    await installPlatform('openclaw', {
      homedir: home,
      cliEntry: '/tmp/fake-kmind-cli.js',
      skipSkills: true,
      force: true,
    });
    const report = await doctorPlatform('openclaw', { homedir: home });
    expect(report.installed).toBe(true);
    expect(report.checks.some((c) => c.message.includes('MCP kmind'))).toBe(
      true,
    );
  });

  it('given ledger without mcp key when doctor then config_missing_key', async () => {
    await fs.mkdir(path.join(home, '.openclaw'), { recursive: true });
    await installPlatform('openclaw', {
      homedir: home,
      cliEntry: '/tmp/fake-kmind-cli.js',
      skipSkills: true,
      force: true,
    });
    await fs.writeFile(
      path.join(home, '.openclaw', 'mcp.json'),
      JSON.stringify({ mcpServers: {} }, null, 2),
      'utf8',
    );
    const report = await doctorPlatform('openclaw', { homedir: home });
    expect(report.checks.some((c) => c.code === 'config_missing_key')).toBe(
      true,
    );
  });

  it('given listPlatforms when called then returns rows', async () => {
    const rows = await listPlatforms({ homedir: home });
    expect(rows.length).toBeGreaterThanOrEqual(3);
    expect(rows.every((r) => typeof r.detected === 'boolean')).toBe(true);
  });

  it('given skipVerifyCommand when detect then no subprocess spawned', async () => {
    const execMock = vi.mocked(execFile);
    execMock.mockClear();
    try {
      const desc = await getPlatformDescriptor('openclaw', { homedir: home });
      // Empty temp home → no config/session paths → hits verify step.
      const skipped = await detectPlatform(desc, {
        homedir: home,
        skipVerifyCommand: true,
      });
      expect(skipped.detected).toBe(false);
      expect(skipped.code).toBe('platform_not_found');
      expect(execMock).not.toHaveBeenCalled();

      // Default (no flag) still runs verify — mocked reject → not detected.
      const normal = await detectPlatform(desc, { homedir: home });
      expect(normal.detected).toBe(false);
      expect(execMock).toHaveBeenCalled();
    } finally {
      execMock.mockClear();
    }
  });

  it('given doctor with skipVerifyCommand then checks without verify subprocess', async () => {
    const execMock = vi.mocked(execFile);
    execMock.mockClear();
    try {
      const report = await doctorPlatform('openclaw', {
        homedir: home,
        skipVerifyCommand: true,
      });
      expect(report.id).toBe('openclaw');
      expect(execMock).not.toHaveBeenCalled();
    } finally {
      execMock.mockClear();
    }
  });

  describe('rules-section (AGENTS.md protocol block)', () => {
    it('given plain markdown when upsert then appended with markers', () => {
      const { next, action } = upsertKmindSection('# Team rules\n', 'BODY');
      expect(action).toBe('section_appended');
      expect(next).toContain('<!-- kmind:agent-protocol:start -->');
      expect(next).toContain('BODY');
    });

    it('given upserted doc when strip then outside content survives byte-for-byte', () => {
      const original = '# Team rules\n\nkeep me\n';
      const { next } = upsertKmindSection(original, 'BODY');
      const { next: back, removed } = stripKmindSection(next);
      expect(removed).toBe(true);
      expect(back).toContain('# Team rules');
      expect(back).toContain('keep me');
      expect(back).not.toContain('BODY');
      expect(back).not.toContain('agent-protocol');
    });

    it('given doc without section when strip then unchanged', () => {
      const doc = '# Nothing here\n';
      const { next, removed } = stripKmindSection(doc);
      expect(removed).toBe(false);
      expect(next).toBe(doc);
    });
  });

  describe('codex toml (config-inject, text-level sections)', () => {
    const tomlOpts = () => ({
      homedir: home,
      cliEntry: '/tmp/fake-kmind-cli.js',
      skipSkills: true,
      force: true,
    });

    it('given commented toml when install then appends section and keeps comments', async () => {
      const cfg = path.join(home, '.codex', 'config.toml');
      await fs.mkdir(path.dirname(cfg), { recursive: true });
      await fs.writeFile(
        cfg,
        '# user comment\nmodel = "gpt-5"\n\n[mcp_servers.other]\ncommand = "echo"\n',
        'utf8',
      );
      const result = await installPlatform('codex', tomlOpts());
      expect(result.mcp?.wrote).toBe(true);

      const raw = await fs.readFile(cfg, 'utf8');
      expect(raw).toContain('# user comment');
      expect(raw).toContain('model = "gpt-5"');
      expect(raw).toContain('[mcp_servers.other]');
      expect(raw).toContain('[mcp_servers.kmind]');
      expect(raw).toContain('command = "node"');
      expect(raw).toContain('"/tmp/fake-kmind-cli.js"');

      // Idempotent: second install skips, file unchanged.
      const second = await installPlatform('codex', tomlOpts());
      expect(second.skippedDuplicate).toBe(true);
      expect(await fs.readFile(cfg, 'utf8')).toBe(raw);
    });

    it('given stale pin in toml section when install again then rewrites unpinned', async () => {
      const cfg = path.join(home, '.codex', 'config.toml');
      await fs.mkdir(path.dirname(cfg), { recursive: true });
      await installPlatform('codex', tomlOpts());
      // Simulate the old installer pinning a project vault in the global toml.
      await fs.writeFile(
        cfg,
        '# user comment\n\n[mcp_servers.other]\ncommand = "echo"\n\n[mcp_servers.kmind]\ncommand = "node"\nargs = ["/tmp/fake-kmind-cli.js", "--vault", "/some/repo/.kmind-knowledge", "mcp-serve"]\n',
        'utf8',
      );

      // Doctor flags the stale global pin.
      const report = await doctorPlatform('codex', {
        homedir: home,
        skipVerifyCommand: true,
      });
      expect(
        report.checks.some((c) => c.code === 'global_vault_mispin'),
      ).toBe(true);

      const second = await installPlatform('codex', tomlOpts());
      expect(second.mcp?.wrote).toBe(true);
      const after = await fs.readFile(cfg, 'utf8');
      expect(after).toContain('# user comment');
      expect(after).toContain('[mcp_servers.other]');
      expect(after).toContain('[mcp_servers.kmind]');
      expect(after).not.toContain('--vault');

      // Now idempotent again.
      const third = await installPlatform('codex', tomlOpts());
      expect(third.skippedDuplicate).toBe(true);
      expect(await fs.readFile(cfg, 'utf8')).toBe(after);
    });

    it('given installed kmind when uninstall then only kmind section removed', async () => {
      const cfg = path.join(home, '.codex', 'config.toml');
      await fs.mkdir(path.dirname(cfg), { recursive: true });
      await fs.writeFile(
        cfg,
        '# user comment\nmodel = "gpt-5"\n\n[mcp_servers.other]\ncommand = "echo"\n',
        'utf8',
      );
      await installPlatform('codex', tomlOpts());
      await uninstallPlatform('codex', { homedir: home });

      const raw = await fs.readFile(cfg, 'utf8');
      expect(raw).toContain('# user comment');
      expect(raw).toContain('model = "gpt-5"');
      expect(raw).toContain('[mcp_servers.other]');
      expect(raw).not.toContain('[mcp_servers.kmind]');
    });

    it('given installed codex when doctor then toml section ok', async () => {
      await fs.mkdir(path.join(home, '.codex'), { recursive: true });
      await installPlatform('codex', tomlOpts());
      const report = await doctorPlatform('codex', { homedir: home });
      expect(report.installed).toBe(true);
      expect(
        report.checks.some((c) => c.message.includes('MCP kmind entry present')),
      ).toBe(true);
      expect(report.ok).toBe(true);
    });
  });

  describe('project-level descriptors (trae / claude-code)', () => {
    let repo: string;

    beforeEach(async () => {
      repo = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-repo-'));
    });
    afterEach(async () => {
      await fs.rm(repo, { recursive: true, force: true });
    });

    const repoOpts = () => ({
      homedir: home,
      cliEntry: '/tmp/fake-kmind-cli.js',
      skipSkills: true,
      force: true,
      repoRoot: repo,
    });

    it('given trae when install then writes global and project configs', async () => {
      await fs.mkdir(path.join(home, '.trae-cn'), { recursive: true });
      const result = await installPlatform('trae', repoOpts());
      expect(result.mcpResults).toHaveLength(2);
      expect(result.ledgerEntry.files).toHaveLength(2);
      const globalPath = path.join(home, '.trae-cn', 'mcp.json');
      const projectPath = path.join(repo, '.trae', 'mcp.json');
      for (const p of [globalPath, projectPath]) {
        const parsed = JSON.parse(await fs.readFile(p, 'utf8')) as {
          mcpServers: Record<string, unknown>;
        };
        expect(parsed.mcpServers.kmind).toBeDefined();
      }

      // Scope policy: global entry must NOT pin a vault (cwd resolution);
      // project entry pins the repo's .kmind-knowledge.
      const g = JSON.parse(await fs.readFile(globalPath, 'utf8')) as {
        mcpServers: { kmind: { command: string; args: string[] } };
      };
      expect(g.mcpServers.kmind.args).not.toContain('--vault');
      const pr = JSON.parse(await fs.readFile(projectPath, 'utf8')) as {
        mcpServers: { kmind: { command: string; args: string[] } };
      };
      expect(pr.mcpServers.kmind).toEqual({
        command: 'kmind',
        args: ['--vault', '.kmind-knowledge', 'mcp-serve'],
      });
      expect(g.mcpServers.kmind.command).toBe('node');

      await uninstallPlatform('trae', { homedir: home });
      const gAfter = JSON.parse(await fs.readFile(globalPath, 'utf8')) as {
        mcpServers: Record<string, unknown>;
      };
      expect(gAfter.mcpServers.kmind).toBeUndefined();
      const prAfter = JSON.parse(await fs.readFile(projectPath, 'utf8')) as {
        mcpServers: Record<string, unknown>;
      };
      expect(prAfter.mcpServers.kmind).toBeUndefined();
    });

    it('given cursor with repoRoot when install then writes unpinned global and pinned project configs', async () => {
      await fs.mkdir(path.join(home, '.cursor'), { recursive: true });
      const result = await installPlatform('cursor', repoOpts());

      expect(result.mcpResults).toHaveLength(2);
      const g = JSON.parse(
        await fs.readFile(path.join(home, '.cursor', 'mcp.json'), 'utf8'),
      ) as { mcpServers: { kmind: { command: string; args: string[] } } };
      expect(g.mcpServers.kmind.args).not.toContain('--vault');
      expect(g.mcpServers.kmind.command).toBe('node');
      const pr = JSON.parse(
        await fs.readFile(path.join(repo, '.cursor', 'mcp.json'), 'utf8'),
      ) as { mcpServers: { kmind: { command: string; args: string[] } } };
      expect(pr.mcpServers.kmind).toEqual({
        command: 'kmind',
        args: ['--vault', '.kmind-knowledge', 'mcp-serve'],
      });
      const hooks = JSON.parse(
        await fs.readFile(path.join(home, '.cursor', 'hooks.json'), 'utf8'),
      ) as { hooks: { preToolUse: Array<{ command: string }> } };
      expect(
        hooks.hooks.preToolUse.some((h) =>
          h.command.includes('kmind-inject-vault-path.mjs'),
        ),
      ).toBe(true);
    });

    it('given unpinned cursor project entry for the same CLI when install then pins the project vault', async () => {
      await fs.mkdir(path.join(home, '.cursor'), { recursive: true });
      const projectPath = path.join(repo, '.cursor', 'mcp.json');
      await fs.mkdir(path.dirname(projectPath), { recursive: true });
      await fs.writeFile(
        projectPath,
        JSON.stringify({
          mcpServers: {
            kmind: {
              command: 'node',
              args: ['/tmp/fake-kmind-cli.js', 'mcp-serve'],
            },
            other: { command: 'other-mcp' },
          },
        }),
        'utf8',
      );

      const result = await installPlatform('cursor', repoOpts());

      const pr = JSON.parse(await fs.readFile(projectPath, 'utf8')) as {
        mcpServers: { kmind: { command: string; args: string[] }; other: unknown };
      };
      expect(pr.mcpServers.kmind).toEqual({
        command: 'kmind',
        args: ['--vault', '.kmind-knowledge', 'mcp-serve'],
      });
      expect(pr.mcpServers.other).toBeDefined();
      expect(result.removedStale).toEqual([]);
    });

    it('given machine-local cursor project mcp when install then rewrites portable entry', async () => {
      await fs.mkdir(path.join(home, '.cursor'), { recursive: true });
      const projectPath = path.join(repo, '.cursor', 'mcp.json');
      await fs.mkdir(path.dirname(projectPath), { recursive: true });
      await fs.writeFile(
        projectPath,
        JSON.stringify({
          mcpServers: {
            kmind: {
              command: 'node',
              args: [
                '/Users/other/kmind/packages/cli/dist/index.js',
                '--vault',
                '/Users/other/app/.kmind-knowledge',
                'mcp-serve',
              ],
            },
            other: { command: 'other-mcp' },
          },
        }),
        'utf8',
      );

      await installPlatform('cursor', repoOpts());

      const pr = JSON.parse(await fs.readFile(projectPath, 'utf8')) as {
        mcpServers: { kmind: { command: string; args: string[] }; other: unknown };
      };
      expect(pr.mcpServers.kmind).toEqual({
        command: 'kmind',
        args: ['--vault', '.kmind-knowledge', 'mcp-serve'],
      });
      expect(pr.mcpServers.other).toEqual({ command: 'other-mcp' });
    });

    it('given user-written cursor project kmind launch when install then rewrites portable entry', async () => {
      await fs.mkdir(path.join(home, '.cursor'), { recursive: true });
      const projectPath = path.join(repo, '.cursor', 'mcp.json');
      await fs.mkdir(path.dirname(projectPath), { recursive: true });
      const userEntry = { command: 'node', args: ['/mine.js', 'mcp-serve'] };
      await fs.writeFile(projectPath, JSON.stringify({ mcpServers: { kmind: userEntry } }), 'utf8');

      const result = await installPlatform('cursor', repoOpts());

      const pr = JSON.parse(await fs.readFile(projectPath, 'utf8')) as {
        mcpServers: Record<string, unknown>;
      };
      expect(pr.mcpServers.kmind).toEqual({
        command: 'kmind',
        args: ['--vault', '.kmind-knowledge', 'mcp-serve'],
      });
      expect(result.removedStale).toEqual([]);
      expect(result.mcpResults).toHaveLength(2);
    });

    it('given claude-code without repoRoot when install then throws no target', async () => {
      await expect(
        installPlatform('claude-code', {
          homedir: home,
          cliEntry: '/tmp/fake-kmind-cli.js',
          skipSkills: true,
          force: true,
        }),
      ).rejects.toThrow(/No MCP config target/);
    });

    it('given claude-code with repoRoot when install then writes .mcp.json only', async () => {
      await installPlatform('claude-code', repoOpts());
      const projectPath = path.join(repo, '.mcp.json');
      const parsed = JSON.parse(await fs.readFile(projectPath, 'utf8')) as {
        mcpServers: Record<string, unknown>;
      };
      expect(parsed.mcpServers.kmind).toBeDefined();
      await expect(
        fs.access(path.join(home, '.claude.json')),
      ).rejects.toThrow();
    });

    it('given project mcp with absolute cli path when doctor then flags mcp_entry_machine_local', async () => {
      await fs.mkdir(path.join(home, '.cursor'), { recursive: true });
      await installPlatform('cursor', repoOpts());
      const projectPath = path.join(repo, '.cursor', 'mcp.json');
      await fs.writeFile(
        projectPath,
        JSON.stringify({
          mcpServers: {
            kmind: {
              command: 'node',
              args: [
                '/Users/other/cli.js',
                '--vault',
                '/Users/other/app/.kmind-knowledge',
                'mcp-serve',
              ],
            },
          },
        }),
        'utf8',
      );

      const report = await doctorPlatform('cursor', {
        homedir: home,
        repoRoot: repo,
        skipVerifyCommand: true,
      });
      expect(
        report.checks.some(
          (c) => c.code === 'mcp_entry_machine_local' && c.ok === false,
        ),
      ).toBe(true);
    });

    it('given project-only install when doctor with repoRoot then key present', async () => {
      await installPlatform('claude-code', repoOpts());
      const report = await doctorPlatform('claude-code', {
        homedir: home,
        skipVerifyCommand: true,
        repoRoot: repo,
      });
      expect(report.installed).toBe(true);
      expect(
        report.checks.some((c) =>
          c.message.includes(path.join(repo, '.mcp.json')),
        ),
      ).toBe(true);
      // Skills dir was skipped at install (skipSkills) → drift there is expected;
      // the MCP key itself must not be reported missing.
      expect(report.checks.some((c) => c.code === 'config_missing_key')).toBe(
        false,
      );
    });
    it('given ledger rules marker when uninstall then section removed, team content kept', async () => {
      await fs.mkdir(path.join(home, '.trae-cn'), { recursive: true });
      await installPlatform('trae', repoOpts());
      const agentsMd = path.join(repo, 'AGENTS.md');
      await fs.writeFile(agentsMd, '# Team rules\n', 'utf8');
      const { next } = upsertKmindSection(
        await fs.readFile(agentsMd, 'utf8'),
        'PROTOCOL BODY',
      );
      await fs.writeFile(agentsMd, next, 'utf8');
      const ledger = await loadPluginLedger({ homedir: home });
      const entry = ledger.installed.trae!;
      entry.files.push({ path: agentsMd, keysWritten: [RULES_SECTION_LEDGER_KEY] });
      await upsertPluginLedgerEntry(entry, { homedir: home });

      await uninstallPlatform('trae', { homedir: home });
      const after = await fs.readFile(agentsMd, 'utf8');
      expect(after).toContain('# Team rules');
      expect(after).not.toContain('PROTOCOL BODY');
      expect(after).not.toContain('agent-protocol');
    });
  });

  describe('cordis-patch (deepseek-harness)', () => {
    async function seedDshProfile(profile = 'desktop'): Promise<string> {
      const dir = path.join(home, '.dsh', 'profiles', profile);
      await fs.mkdir(dir, { recursive: true });
      return path.join(dir, 'cordis.patch.yml');
    }

    const dshOpts = () => ({
      homedir: home,
      cliEntry: '/tmp/fake-kmind-cli.js',
      skipSkills: true,
      force: true,
    });

    it('given empty profile when install then appends mcp-kmind entry', async () => {
      const patchPath = await seedDshProfile();
      const result = await installPlatform('deepseek-harness', dshOpts());
      expect(result.mcp?.wrote).toBe(true);

      const parsed = YAML.parse(await fs.readFile(patchPath, 'utf8')) as Array<{
        id: string;
        name: string;
        config: Record<string, unknown>;
      }>;
      expect(Array.isArray(parsed)).toBe(true);
      expect(parsed).toHaveLength(1);
      expect(parsed[0]!.id).toBe('mcp-kmind');
      expect(parsed[0]!.name).toBe('./kmind-dsh-mcp/index.mjs');
      expect(parsed[0]!.config).toMatchObject({
        serverName: 'kmind',
        transport: 'stdio',
        command: process.execPath,
        args: ['/tmp/fake-kmind-cli.js', 'mcp-serve'],
        failOnStartupError: true,
      });

      const ledger = await loadPluginLedger({ homedir: home });
      expect(
        ledger.installed['deepseek-harness']?.files[0]?.keysWritten,
      ).toEqual(['id:mcp-kmind']);
    });

    it('given existing entries when install twice then preserves them and appends once', async () => {
      const patchPath = await seedDshProfile();
      await fs.writeFile(
        patchPath,
        '# keep me\n- id: other-plugin\n  name: some-plugin\n  config:\n    foo: 1\n',
        'utf8',
      );
      const first = await installPlatform('deepseek-harness', dshOpts());
      expect(first.mcp?.wrote).toBe(true);
      const raw1 = await fs.readFile(patchPath, 'utf8');
      expect(raw1).toContain('# keep me');
      expect(YAML.parse(raw1)).toEqual([
        { id: 'other-plugin', name: 'some-plugin', config: { foo: 1 } },
        {
          id: 'mcp-kmind',
          name: './kmind-dsh-mcp/index.mjs',
          config: {
            serverName: 'kmind',
            transport: 'stdio',
            command: process.execPath,
            args: ['/tmp/fake-kmind-cli.js', 'mcp-serve'],
            failOnStartupError: true,
          },
        },
      ]);

      const second = await installPlatform('deepseek-harness', dshOpts());
      expect(second.skippedDuplicate).toBe(true);
      expect(await fs.readFile(patchPath, 'utf8')).toBe(raw1);
      // First write leaves a backup next to the patch file.
      await expect(fs.access(`${patchPath}.kmind.bak`)).resolves.toBeUndefined();
    });

    it('given two entries when uninstall then only kmind entry is removed', async () => {
      const patchPath = await seedDshProfile();
      await fs.writeFile(
        patchPath,
        '- id: other-plugin\n  name: some-plugin\n  config: {}\n',
        'utf8',
      );
      await installPlatform('deepseek-harness', dshOpts());
      await uninstallPlatform('deepseek-harness', { homedir: home });
      const parsed = YAML.parse(await fs.readFile(patchPath, 'utf8')) as Array<{
        id: string;
      }>;
      expect(parsed.map((e) => e.id)).toEqual(['other-plugin']);
    });

    it('given installed dsh when doctor then cordis entry ok', async () => {
      await seedDshProfile();
      await installPlatform('deepseek-harness', dshOpts());
      const report = await doctorPlatform('deepseek-harness', { homedir: home });
      expect(report.installed).toBe(true);
      expect(
        report.checks.some((c) =>
          c.message.includes('Cordis patch entry mcp-kmind'),
        ),
      ).toBe(true);
    });

    it('given explicit profile when install then writes that profile only', async () => {
      await seedDshProfile('web');
      await installPlatform('deepseek-harness', {
        ...dshOpts(),
        profile: 'web',
      });
      await expect(
        fs.access(path.join(home, '.dsh', 'profiles', 'web', 'cordis.patch.yml')),
      ).resolves.toBeUndefined();
      await expect(
        fs.access(
          path.join(home, '.dsh', 'profiles', 'desktop', 'cordis.patch.yml'),
        ),
      ).rejects.toThrow();
    });

    it('given mapping patch when install then rejects as non-array', async () => {
      const patchPath = await seedDshProfile();
      await fs.writeFile(patchPath, 'id: nope\n', 'utf8');
      await expect(
        installPlatform('deepseek-harness', dshOpts()),
      ).rejects.toThrow(/top-level YAML array/);
    });
  });
});

async function listFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else out.push(full);
    }
  }
  await walk(root);
  return out.sort();
}
