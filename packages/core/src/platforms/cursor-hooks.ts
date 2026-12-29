import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { KMindError } from '@kmind/shared';
import type { HomedirOptions } from './paths.js';

/** Filename of the Cursor preToolUse hook that injects session vaultPath. */
export const CURSOR_VAULT_HOOK_FILENAME = 'kmind-inject-vault-path.mjs';

/** Substring used to find the hook in user hooks.json, including JSONC. */
export const CURSOR_VAULT_HOOK_MARKER = CURSOR_VAULT_HOOK_FILENAME;

/** Command registered in user-level `~/.cursor/hooks.json`. */
export const CURSOR_VAULT_HOOK_COMMAND = `~/.cursor/hooks/${CURSOR_VAULT_HOOK_FILENAME}`;

const HOOK_ENTRY = {
  command: CURSOR_VAULT_HOOK_COMMAND,
  timeout: 5,
  failClosed: false,
  matcher: 'MCP:kmind_',
} as const;

export interface CursorVaultHookOptions extends HomedirOptions {
  dryRun?: boolean;
}

export interface CursorVaultHookResult {
  hooksConfigPath: string;
  scriptPath: string;
  wrote: boolean;
}

/**
 * Absolute path of the shipped hook script (src in tests, dist after build).
 */
export function cursorVaultHookTemplatePath(): string {
  return path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    'hooks',
    CURSOR_VAULT_HOOK_FILENAME,
  );
}

/**
 * User-level Cursor hook paths under `homedir`.
 */
export function cursorVaultHookPaths(options: HomedirOptions = {}): {
  hooksConfigPath: string;
  scriptPath: string;
  hooksDir: string;
} {
  const home = options.homedir ?? os.homedir();
  const cursorDir = path.join(home, '.cursor');
  return {
    hooksConfigPath: path.join(cursorDir, 'hooks.json'),
    scriptPath: path.join(cursorDir, 'hooks', CURSOR_VAULT_HOOK_FILENAME),
    hooksDir: path.join(cursorDir, 'hooks'),
  };
}

/**
 * True when user hooks.json already registers the vault-path hook.
 */
export async function cursorVaultHookInstalled(
  options: HomedirOptions = {},
): Promise<boolean> {
  const { hooksConfigPath, scriptPath } = cursorVaultHookPaths(options);
  try {
    await fs.access(scriptPath);
    const raw = await fs.readFile(hooksConfigPath, 'utf8');
    return raw.includes(CURSOR_VAULT_HOOK_MARKER);
  } catch {
    return false;
  }
}

/**
 * Install the Cursor vault-path hook: copy the script and merge hooks.json.
 * Idempotent. Preserves unrelated hooks and JSONC comments.
 */
export async function installCursorVaultHook(
  options: CursorVaultHookOptions = {},
): Promise<CursorVaultHookResult> {
  const paths = cursorVaultHookPaths(options);
  if (options.dryRun) {
    return { ...paths, wrote: false };
  }

  const template = cursorVaultHookTemplatePath();
  let script: string;
  try {
    script = await fs.readFile(template, 'utf8');
  } catch (err) {
    throw new KMindError(`Cursor vault hook template missing: ${template}`, {
      category: 'ADAPTER_ERROR',
      severity: 'medium',
      retryable: false,
      suggestion: 'Rebuild @kmind/core so hooks/*.mjs is copied next to dist',
      cause: err,
    });
  }

  await fs.mkdir(paths.hooksDir, { recursive: true });
  const scriptChanged = !(await fileEquals(paths.scriptPath, script));
  await fs.writeFile(paths.scriptPath, script, { encoding: 'utf8', mode: 0o755 });
  await fs.chmod(paths.scriptPath, 0o755);

  let existing = '';
  try {
    existing = await fs.readFile(paths.hooksConfigPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }

  const next = mergeCursorVaultHookConfig(existing);
  if (next !== existing) {
    await fs.mkdir(path.dirname(paths.hooksConfigPath), { recursive: true });
    await fs.writeFile(paths.hooksConfigPath, next, 'utf8');
  }
  return {
    hooksConfigPath: paths.hooksConfigPath,
    scriptPath: paths.scriptPath,
    wrote: scriptChanged || next !== existing,
  };
}

/**
 * Remove the vault-path hook entry and script. Leaves other hooks untouched.
 */
export async function uninstallCursorVaultHook(
  options: CursorVaultHookOptions = {},
): Promise<void> {
  if (options.dryRun) return;
  const paths = cursorVaultHookPaths(options);
  try {
    const raw = await fs.readFile(paths.hooksConfigPath, 'utf8');
    const next = removeCursorVaultHookConfig(raw);
    if (next !== raw) {
      await fs.writeFile(paths.hooksConfigPath, next, 'utf8');
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  await fs.rm(paths.scriptPath, { force: true });
}

/**
 * Merge the vault-path hook into hooks.json text (JSON or JSONC).
 */
export function mergeCursorVaultHookConfig(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return `${JSON.stringify({ version: 1, hooks: { preToolUse: [HOOK_ENTRY] } }, null, 2)}\n`;
  }
  if (trimmed.includes(CURSOR_VAULT_HOOK_MARKER)) {
    return raw.endsWith('\n') ? raw : `${raw}\n`;
  }

  try {
    const parsed = JSON.parse(trimmed) as {
      version?: number;
      hooks?: Record<string, unknown>;
    };
    const hooks =
      parsed.hooks && typeof parsed.hooks === 'object' && !Array.isArray(parsed.hooks)
        ? parsed.hooks
        : {};
    const pre = Array.isArray(hooks.preToolUse) ? hooks.preToolUse : [];
    hooks.preToolUse = [HOOK_ENTRY, ...pre];
    parsed.hooks = hooks;
    if (parsed.version == null) parsed.version = 1;
    return `${JSON.stringify(parsed, null, 2)}\n`;
  } catch {
    return mergeCursorVaultHookJsonc(raw);
  }
}

/**
 * Remove the vault-path hook from hooks.json text (JSON or JSONC).
 */
export function removeCursorVaultHookConfig(raw: string): string {
  if (!raw.includes(CURSOR_VAULT_HOOK_MARKER)) return raw;
  try {
    const parsed = JSON.parse(raw) as {
      hooks?: { preToolUse?: Array<{ command?: string }> };
    };
    const pre = parsed.hooks?.preToolUse;
    if (Array.isArray(pre) && parsed.hooks) {
      parsed.hooks.preToolUse = pre.filter(
        (item) => !String(item?.command ?? '').includes(CURSOR_VAULT_HOOK_MARKER),
      );
    }
    return `${JSON.stringify(parsed, null, 2)}\n`;
  } catch {
    return raw.replace(
      /,?\s*\{[^{}]*kmind-inject-vault-path\.mjs[^{}]*\}/g,
      '',
    );
  }
}

function mergeCursorVaultHookJsonc(raw: string): string {
  const entry = JSON.stringify(HOOK_ENTRY);
  const pre = /"preToolUse"\s*:\s*\[/;
  if (pre.test(raw)) {
    return raw.replace(pre, `"preToolUse": [\n      ${entry},`);
  }
  const hooks = /"hooks"\s*:\s*\{/;
  if (hooks.test(raw)) {
    return raw.replace(hooks, `"hooks": {\n    "preToolUse": [\n      ${entry}\n    ],`);
  }
  return `${JSON.stringify({ version: 1, hooks: { preToolUse: [HOOK_ENTRY] } }, null, 2)}\n`;
}

async function fileEquals(filePath: string, expected: string): Promise<boolean> {
  try {
    const current = await fs.readFile(filePath, 'utf8');
    return current === expected;
  } catch {
    return false;
  }
}
