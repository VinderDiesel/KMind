import { chmodSync, mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createKnowledgeAsset, resetFactoryCounters } from '@kmind/shared';
import { createVault } from '../storage/vault.js';
import { MarkdownStore } from '../storage/markdown-store.js';
import {
  agentHealthFilePath,
  collectAgentHealth,
  readAgentHealthFile,
  writeAgentHealthFile,
} from './agent-health.js';

describe('collectAgentHealth', () => {
  let repo: string;
  let home: string;
  let binDir: string;

  beforeEach(async () => {
    resetFactoryCounters();
    repo = mkdtempSync(path.join(tmpdir(), 'kmind-agent-health-'));
    home = mkdtempSync(path.join(tmpdir(), 'kmind-agent-home-'));
    binDir = mkdtempSync(path.join(tmpdir(), 'kmind-agent-bin-'));
    mkdirSync(path.join(repo, '.git'), { recursive: true });
    const vault = createVault(path.join(repo, '.kmind-knowledge'));
    await vault.init();
    const md = new MarkdownStore(vault.knowledgeDir);
    await md.write(
      createKnowledgeAsset({
        id: 'k-2026-12-30-090',
        title: 'agent health fixture',
        type: 'pitfall',
        project: 'demo',
        body: 'empty index should be diagnosed',
      }),
    );
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
    rmSync(binDir, { recursive: true, force: true });
  });

  it('given repo without kmind on PATH when collectAgentHealth then cli_not_on_path', async () => {
    const report = await collectAgentHealth({
      cwd: repo,
      homedir: home,
      platform: 'cursor',
      pathEnv: '/usr/bin',
      now: () => new Date('2026-12-30T00:00:00.000Z'),
    });
    expect(report.ok).toBe(false);
    expect(report.issues.map((i) => i.code)).toContain('cli_not_on_path');
    expect(report.issues.find((i) => i.code === 'cli_not_on_path')?.fix).toMatch(
      /安装/,
    );
    expect(report.repoRoot).toBe(repo);
    expect(report.diagnosedAt).toBe('2026-12-30T00:00:00.000Z');
  });

  it('given markdown cards and empty index when collectAgentHealth then rebuilds instead of index_missing', async () => {
    const kmindBin = path.join(binDir, 'kmind');
    writeFileSync(kmindBin, '#!/bin/sh\n', 'utf8');
    chmodSync(kmindBin, 0o755);

    const report = await collectAgentHealth({
      cwd: repo,
      homedir: home,
      platform: 'cursor',
      pathEnv: `${binDir}${path.delimiter}/usr/bin`,
    });
    expect(report.issues.map((i) => i.code)).not.toContain('cli_not_on_path');
    expect(report.issues.map((i) => i.code)).not.toContain('index_missing');
  });

  it('given CLI file outside PATH when collectAgentHealth then still cli_not_on_path', async () => {
    writeFileSync(path.join(repo, 'kmind'), '#!/bin/sh\n', 'utf8');
    chmodSync(path.join(repo, 'kmind'), 0o755);
    const report = await collectAgentHealth({
      cwd: repo,
      homedir: home,
      pathEnv: '/usr/bin',
    });
    expect(report.issues.map((i) => i.code)).toContain('cli_not_on_path');
  });

  it('given claude project mcp with absolute path when collectAgentHealth then mcp_entry_machine_local', async () => {
    const kmindBin = path.join(binDir, 'kmind');
    writeFileSync(kmindBin, '#!/bin/sh\n', 'utf8');
    chmodSync(kmindBin, 0o755);
    writeFileSync(
      path.join(repo, '.mcp.json'),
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
    const report = await collectAgentHealth({
      cwd: repo,
      homedir: home,
      pathEnv: `${binDir}${path.delimiter}/usr/bin`,
    });
    expect(report.issues.map((i) => i.code)).toContain('mcp_entry_machine_local');
  });
});

describe('agent health circuit breaker file', () => {
  let vaultRoot: string;

  beforeEach(() => {
    vaultRoot = mkdtempSync(path.join(tmpdir(), 'kmind-agent-breaker-'));
  });

  afterEach(() => {
    rmSync(vaultRoot, { recursive: true, force: true });
  });

  it('given vault root when agentHealthFilePath then stays under run/', () => {
    expect(agentHealthFilePath('/repo/.kmind-knowledge')).toBe(
      path.join('/repo/.kmind-knowledge', 'run', 'agent-health.json'),
    );
  });

  it('given corrupt health json when readAgentHealthFile then returns null', async () => {
    mkdirSync(path.join(vaultRoot, 'run'), { recursive: true });
    writeFileSync(path.join(vaultRoot, 'run', 'agent-health.json'), '{', 'utf8');
    await expect(readAgentHealthFile(vaultRoot)).resolves.toBeNull();
  });

  it('given non-object health json when readAgentHealthFile then returns null', async () => {
    mkdirSync(path.join(vaultRoot, 'run'), { recursive: true });
    writeFileSync(
      path.join(vaultRoot, 'run', 'agent-health.json'),
      '[]',
      'utf8',
    );
    await expect(readAgentHealthFile(vaultRoot)).resolves.toBeNull();
  });

  it('given unhealthy report when writeAgentHealthFile then roundtrips', async () => {
    const report = {
      ok: false,
      diagnosedAt: '2026-12-30T00:00:00.000Z',
      repoRoot: '/repo',
      issues: [
        { code: 'cli_not_on_path' as const, message: 'missing', fix: 'install' },
      ],
    };
    await writeAgentHealthFile(vaultRoot, report);
    await expect(readAgentHealthFile(vaultRoot)).resolves.toEqual(report);
    expect(path.basename(path.dirname(agentHealthFilePath(vaultRoot)))).toBe(
      'run',
    );
  });
});

