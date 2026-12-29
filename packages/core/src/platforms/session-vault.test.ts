import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  doctorPlatform,
  installPlatform,
  uninstallPlatform,
} from './index.js';
import {
  dshVaultPluginInstalled,
  hermesVaultPluginInstalled,
  installHermesVaultPlugin,
  installQoderVaultHook,
  mergeQoderVaultHookConfig,
  qoderVaultHookInstalled,
  qoderVaultHookPaths,
  qoderVaultHookTemplatePath,
  uninstallQoderVaultHook,
} from './session-vault.js';

function runQoderHook(payload: unknown): Record<string, unknown> {
  const result = spawnSync(process.execPath, [qoderVaultHookTemplatePath()], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
  });
  expect(result.status).toBe(0);
  return JSON.parse(result.stdout) as Record<string, unknown>;
}

describe('session vault locators', () => {
  let home: string;
  let repo: string;

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-session-vault-'));
    repo = path.join(home, 'repo');
    await fs.mkdir(path.join(repo, '.kmind-knowledge'), { recursive: true });
    await fs.writeFile(
      path.join(repo, '.kmind-knowledge', 'config.yaml'),
      'project: demo\n',
    );
  });

  afterEach(async () => {
    await fs.rm(home, { recursive: true, force: true });
  });

  it('given Qoder cwd inside a project when kmind tool lacks vaultPath then injects it', () => {
    const out = runQoderHook({
      hook_event_name: 'PreToolUse',
      tool_name: 'mcp__kmind__kmind_vaults',
      tool_input: {},
      cwd: repo,
    });
    expect(out).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'allow',
        updatedInput: {
          vaultPath: path.join(repo, '.kmind-knowledge'),
        },
      },
    });
  });

  it('given personal-only Qoder call when hook runs then leaves args unchanged', () => {
    const out = runQoderHook({
      tool_name: 'kmind_pack',
      tool_input: { query: 'x', scope: 'personal' },
      cwd: repo,
    });
    expect(out).toEqual({});
  });

  it('given existing Qoder hooks when install then prepends vault hook and uninstall removes only it', async () => {
    const settingsPath = qoderVaultHookPaths('qoder-cn', { homedir: home }).settingsPath;
    await fs.mkdir(path.dirname(settingsPath), { recursive: true });
    await fs.writeFile(
      settingsPath,
      JSON.stringify(
        {
          hooks: {
            PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'echo keep' }] }],
          },
        },
        null,
        2,
      ),
      'utf8',
    );

    await installQoderVaultHook('qoder-cn', { homedir: home });
    expect(await qoderVaultHookInstalled('qoder-cn', { homedir: home })).toBe(true);
    const installed = JSON.parse(await fs.readFile(settingsPath, 'utf8')) as {
      hooks: { PreToolUse: Array<{ hooks: Array<{ command: string }> }> };
    };
    expect(installed.hooks.PreToolUse[0]?.hooks[0]?.command).toContain(
      'kmind-inject-vault-path-qoder.mjs',
    );
    expect(installed.hooks.PreToolUse[1]?.hooks[0]?.command).toBe('echo keep');

    await uninstallQoderVaultHook('qoder-cn', { homedir: home });
    const removed = await fs.readFile(settingsPath, 'utf8');
    expect(removed).toContain('echo keep');
    expect(removed).not.toContain('kmind-inject-vault-path-qoder.mjs');
  });

  it('given Hermes config when plugin install then enables middleware plugin', async () => {
    await fs.mkdir(path.join(home, '.hermes'), { recursive: true });
    await fs.writeFile(
      path.join(home, '.hermes', 'config.yaml'),
      'plugins:\n  enabled:\n    - orca-status\n',
      'utf8',
    );
    await installHermesVaultPlugin({ homedir: home });
    expect(await hermesVaultPluginInstalled({ homedir: home })).toBe(true);
    const raw = await fs.readFile(path.join(home, '.hermes', 'config.yaml'), 'utf8');
    expect(raw).toContain('kmind-vault-path');
    expect(raw).toContain('orca-status');
  });

  it('given deepseek-harness install when doctor then vault plugin is present and global vault is unpinned', async () => {
    const patchDir = path.join(home, '.dsh', 'profiles', 'desktop');
    await fs.mkdir(patchDir, { recursive: true });
    await installPlatform('deepseek-harness', {
      homedir: home,
      cliEntry: '/tmp/fake-kmind-cli.js',
      skipSkills: true,
      force: true,
    });
    const patchPath = path.join(patchDir, 'cordis.patch.yml');
    expect(await dshVaultPluginInstalled(patchPath)).toBe(true);
    const patch = await fs.readFile(patchPath, 'utf8');
    expect(patch).toContain('./kmind-dsh-mcp/index.mjs');
    expect(patch).not.toContain('--vault');

    const report = await doctorPlatform('deepseek-harness', {
      homedir: home,
      skipVerifyCommand: true,
    });
    expect(report.checks.some((c) => c.code === 'session_vault_locator_missing')).toBe(
      false,
    );
    expect(report.checks.some((c) => c.code === 'global_vault_mispin')).toBe(false);

    await fs.writeFile(
      patchPath,
      [
        '- id: mcp-kmind',
        '  name: ./kmind-dsh-mcp/index.mjs',
        '  config:',
        '    serverName: kmind',
        '    transport: stdio',
        '    command: node',
        '    args:',
        '      - /tmp/fake-kmind-cli.js',
        '      - --vault',
        '      - /tmp/repo/.kmind-knowledge',
        '      - mcp-serve',
        '',
      ].join('\n'),
      'utf8',
    );
    const pinned = await doctorPlatform('deepseek-harness', {
      homedir: home,
      skipVerifyCommand: true,
    });
    expect(pinned.checks.some((c) => c.code === 'global_vault_mispin')).toBe(true);

    await uninstallPlatform('deepseek-harness', { homedir: home });
    expect(await dshVaultPluginInstalled(patchPath)).toBe(false);
  });

  it('given empty settings text when merge Qoder hook then creates PreToolUse entry', () => {
    const next = mergeQoderVaultHookConfig('', 'node hook.mjs');
    expect(next).toContain('PreToolUse');
    expect(next).toContain('node hook.mjs');
  });
});
