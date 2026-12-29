import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  cursorVaultHookInstalled,
  cursorVaultHookTemplatePath,
  installCursorVaultHook,
  mergeCursorVaultHookConfig,
  removeCursorVaultHookConfig,
  uninstallCursorVaultHook,
  CURSOR_VAULT_HOOK_MARKER,
} from './cursor-hooks.js';

function runHook(payload: unknown): Record<string, unknown> {
  const result = spawnSync(process.execPath, [cursorVaultHookTemplatePath()], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
  });
  expect(result.status).toBe(0);
  return JSON.parse(result.stdout) as Record<string, unknown>;
}

describe('cursor vault hook script', () => {
  let repo: string;

  beforeEach(async () => {
    repo = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-hook-repo-'));
    await fs.mkdir(path.join(repo, '.kmind-knowledge'), { recursive: true });
    await fs.writeFile(path.join(repo, '.kmind-knowledge', 'config.yaml'), 'project: demo\n');
  });

  afterEach(async () => {
    await fs.rm(repo, { recursive: true, force: true });
  });

  it('given MCP kmind_vaults without vaultPath when workspace has a project vault then injects vaultPath', () => {
    const out = runHook({
      hook_event_name: 'preToolUse',
      tool_name: 'MCP:kmind_vaults',
      tool_input: {},
      workspace_roots: [repo],
    });
    expect(out.permission).toBe('allow');
    expect(out.updated_input).toEqual({
      vaultPath: path.join(repo, '.kmind-knowledge'),
    });
  });

  it('given nested workspace root when hook runs then walks up to the project vault', async () => {
    const nested = path.join(repo, 'packages', 'core');
    await fs.mkdir(nested, { recursive: true });
    const out = runHook({
      tool_name: 'MCP:kmind_pack',
      tool_input: { query: 'locate' },
      workspace_roots: [nested],
    });
    expect(out.updated_input).toEqual({
      query: 'locate',
      vaultPath: path.join(repo, '.kmind-knowledge'),
    });
  });

  it('given explicit vaultPath when hook runs then keeps the caller path', () => {
    const out = runHook({
      tool_name: 'MCP:kmind_search',
      tool_input: { query: 'x', vaultPath: '/already/set' },
      workspace_roots: [repo],
    });
    expect(out.updated_input).toBeUndefined();
  });

  it('given personal-only scope when hook runs then does not inject vaultPath', () => {
    const out = runHook({
      tool_name: 'MCP:kmind_pack',
      tool_input: { query: 'pattern', scope: 'personal' },
      workspace_roots: [repo],
    });
    expect(out.updated_input).toBeUndefined();
  });

  it('given CallDynamicTool wrapper when inner tool is kmind then injects nested vaultPath', () => {
    const out = runHook({
      tool_name: 'CallDynamicTool',
      tool_input: {
        namespace: 'user-kmind',
        toolName: 'kmind_vaults',
        arguments: {},
      },
      workspace_roots: [repo],
    });
    expect(out.updated_input).toEqual({
      namespace: 'user-kmind',
      toolName: 'kmind_vaults',
      arguments: { vaultPath: path.join(repo, '.kmind-knowledge') },
    });
  });

  it('given non-kmind tool when hook runs then leaves input unchanged', () => {
    const out = runHook({
      tool_name: 'Shell',
      tool_input: { command: 'ls' },
      workspace_roots: [repo],
    });
    expect(out.updated_input).toBeUndefined();
    expect(out.permission).toBe('allow');
  });
});

describe('cursor vault hook install', () => {
  let home: string;

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-hook-home-'));
  });

  afterEach(async () => {
    await fs.rm(home, { recursive: true, force: true });
  });

  it('given empty home when install then writes script and hooks.json', async () => {
    const result = await installCursorVaultHook({ homedir: home });
    expect(result.wrote).toBe(true);
    expect(await cursorVaultHookInstalled({ homedir: home })).toBe(true);
    const cfg = JSON.parse(await fs.readFile(result.hooksConfigPath, 'utf8')) as {
      hooks: { preToolUse: Array<{ command: string; matcher?: string }> };
    };
    expect(cfg.hooks.preToolUse[0]?.command).toContain(CURSOR_VAULT_HOOK_MARKER);
    expect(cfg.hooks.preToolUse[0]?.matcher).toBe('MCP:kmind_');
  });

  it('given existing JSONC hooks when install then preserves comments and other hooks', async () => {
    const hooksDir = path.join(home, '.cursor');
    await fs.mkdir(hooksDir, { recursive: true });
    const jsonc = `{
  "version": 1,
  "hooks": {
    // keep me
    "preToolUse": [
      { "command": "./hooks/other.sh", "timeout": 5 }
    ]
  }
}
`;
    await fs.writeFile(path.join(hooksDir, 'hooks.json'), jsonc, 'utf8');

    await installCursorVaultHook({ homedir: home });

    const next = await fs.readFile(path.join(hooksDir, 'hooks.json'), 'utf8');
    expect(next).toContain('// keep me');
    expect(next).toContain('./hooks/other.sh');
    expect(next).toContain(CURSOR_VAULT_HOOK_MARKER);
  });

  it('given installed hook when uninstall then removes only the kmind hook', async () => {
    await fs.mkdir(path.join(home, '.cursor'), { recursive: true });
    await fs.writeFile(
      path.join(home, '.cursor', 'hooks.json'),
      JSON.stringify(
        {
          version: 1,
          hooks: {
            preToolUse: [{ command: './hooks/other.sh' }],
          },
        },
        null,
        2,
      ),
      'utf8',
    );
    await installCursorVaultHook({ homedir: home });
    await uninstallCursorVaultHook({ homedir: home });

    expect(await cursorVaultHookInstalled({ homedir: home })).toBe(false);
    const cfg = JSON.parse(
      await fs.readFile(path.join(home, '.cursor', 'hooks.json'), 'utf8'),
    ) as { hooks: { preToolUse: Array<{ command: string }> } };
    expect(cfg.hooks.preToolUse).toEqual([{ command: './hooks/other.sh' }]);
  });

  it('given JSONC text when merge and remove then round-trips the marker', () => {
    const raw = `{
  "hooks": {
    "preToolUse": [
      { "command": "./hooks/other.sh" }
    ]
  }
}
`;
    const merged = mergeCursorVaultHookConfig(raw);
    expect(merged).toContain(CURSOR_VAULT_HOOK_MARKER);
    const removed = removeCursorVaultHookConfig(merged);
    expect(removed).not.toContain(CURSOR_VAULT_HOOK_MARKER);
    expect(removed).toContain('./hooks/other.sh');
  });
});
