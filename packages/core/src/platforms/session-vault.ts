import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { KMindError } from '@kmind/shared';
import type { HomedirOptions } from './paths.js';
import { expandUserPath } from './paths.js';

const QODER_HOOK_FILENAME = 'kmind-inject-vault-path-qoder.mjs';
const HERMES_PLUGIN_DIRNAME = 'kmind-vault-path';
const DSH_PLUGIN_DIRNAME = 'kmind-dsh-mcp';
const DSH_PLUGIN_ENTRY = './kmind-dsh-mcp/index.mjs';

export interface SessionVaultInstallResult {
  wrote: boolean;
  paths: string[];
}

function hooksRoot(): string {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), 'hooks');
}

function qoderSettingsDir(platformId: 'qoder' | 'qoder-cn'): string {
  return platformId === 'qoder-cn' ? '.qoder-cn' : '.qoder';
}

/**
 * Absolute path of the shipped Qoder vault-path hook (src in tests, dist after build).
 */
export function qoderVaultHookTemplatePath(): string {
  return path.join(hooksRoot(), QODER_HOOK_FILENAME);
}

/**
 * User-level Qoder hook paths.
 */
export function qoderVaultHookPaths(
  platformId: 'qoder' | 'qoder-cn',
  options: HomedirOptions = {},
): { settingsPath: string; scriptPath: string; hooksDir: string } {
  const home = options.homedir ?? os.homedir();
  const root = path.join(home, qoderSettingsDir(platformId));
  return {
    settingsPath: path.join(root, 'settings.json'),
    scriptPath: path.join(root, 'hooks', QODER_HOOK_FILENAME),
    hooksDir: path.join(root, 'hooks'),
  };
}

/**
 * True when Qoder settings already register the vault-path hook and the script exists.
 */
export async function qoderVaultHookInstalled(
  platformId: 'qoder' | 'qoder-cn',
  options: HomedirOptions = {},
): Promise<boolean> {
  const paths = qoderVaultHookPaths(platformId, options);
  try {
    await fs.access(paths.scriptPath);
    const raw = await fs.readFile(paths.settingsPath, 'utf8');
    return raw.includes(QODER_HOOK_FILENAME);
  } catch {
    return false;
  }
}

/**
 * Install the Qoder PreToolUse hook that injects the session cwd vault.
 */
export async function installQoderVaultHook(
  platformId: 'qoder' | 'qoder-cn',
  options: HomedirOptions & { dryRun?: boolean } = {},
): Promise<SessionVaultInstallResult> {
  const paths = qoderVaultHookPaths(platformId, options);
  if (options.dryRun) return { wrote: false, paths: [paths.settingsPath, paths.scriptPath] };

  const template = qoderVaultHookTemplatePath();
  let script: string;
  try {
    script = await fs.readFile(template, 'utf8');
  } catch (err) {
    throw new KMindError(`Qoder vault hook template missing: ${template}`, {
      category: 'ADAPTER_ERROR',
      severity: 'medium',
      retryable: false,
      suggestion: 'Rebuild @kmind/core so hooks are copied next to dist',
      cause: err,
    });
  }

  await fs.mkdir(paths.hooksDir, { recursive: true });
  const scriptChanged = !(await fileEquals(paths.scriptPath, script));
  await fs.writeFile(paths.scriptPath, script, { encoding: 'utf8', mode: 0o755 });
  await fs.chmod(paths.scriptPath, 0o755);

  let existing = '';
  try {
    existing = await fs.readFile(paths.settingsPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  const command = `${JSON.stringify(process.execPath)} ${JSON.stringify(paths.scriptPath)}`;
  const next = mergeQoderVaultHookConfig(existing, command);
  if (next !== existing) {
    await fs.mkdir(path.dirname(paths.settingsPath), { recursive: true });
    await fs.writeFile(paths.settingsPath, next, 'utf8');
  }
  return {
    wrote: scriptChanged || next !== existing,
    paths: [paths.settingsPath, paths.scriptPath],
  };
}

/**
 * Remove the Qoder vault-path hook. Leaves unrelated hooks untouched.
 */
export async function uninstallQoderVaultHook(
  platformId: 'qoder' | 'qoder-cn',
  options: HomedirOptions & { dryRun?: boolean } = {},
): Promise<void> {
  if (options.dryRun) return;
  const paths = qoderVaultHookPaths(platformId, options);
  try {
    const raw = await fs.readFile(paths.settingsPath, 'utf8');
    const next = removeQoderVaultHookConfig(raw);
    if (next !== raw) await fs.writeFile(paths.settingsPath, next, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  await fs.rm(paths.scriptPath, { force: true });
}

/**
 * Merge the Qoder vault-path hook into settings.json text.
 */
export function mergeQoderVaultHookConfig(raw: string, command: string): string {
  const entry = {
    matcher: '*',
    hooks: [{ type: 'command', command, timeout: 5 }],
  };
  const trimmed = raw.trim();
  if (!trimmed) {
    return `${JSON.stringify({ hooks: { PreToolUse: [entry] } }, null, 2)}\n`;
  }
  if (trimmed.includes(QODER_HOOK_FILENAME)) {
    return raw.endsWith('\n') ? raw : `${raw}\n`;
  }
  const parsed = JSON.parse(trimmed) as {
    hooks?: Record<string, unknown>;
  };
  const hooks =
    parsed.hooks && typeof parsed.hooks === 'object' && !Array.isArray(parsed.hooks)
      ? parsed.hooks
      : {};
  const pre = Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse : [];
  hooks.PreToolUse = [entry, ...pre];
  parsed.hooks = hooks;
  return `${JSON.stringify(parsed, null, 2)}\n`;
}

/**
 * Remove the Qoder vault-path hook from settings.json text.
 */
export function removeQoderVaultHookConfig(raw: string): string {
  if (!raw.includes(QODER_HOOK_FILENAME)) return raw;
  const parsed = JSON.parse(raw) as {
    hooks?: { PreToolUse?: Array<{ hooks?: Array<{ command?: string }> }> };
  };
  const pre = parsed.hooks?.PreToolUse;
  if (Array.isArray(pre) && parsed.hooks) {
    parsed.hooks.PreToolUse = pre
      .map((group) => ({
        ...group,
        hooks: Array.isArray(group.hooks)
          ? group.hooks.filter(
              (hook) => !String(hook?.command ?? '').includes(QODER_HOOK_FILENAME),
            )
          : group.hooks,
      }))
      .filter((group) => !Array.isArray(group.hooks) || group.hooks.length > 0);
  }
  return `${JSON.stringify(parsed, null, 2)}\n`;
}

/**
 * Hermes plugin directory under the user Hermes home.
 */
export function hermesVaultPluginPaths(options: HomedirOptions = {}): {
  pluginDir: string;
  configPath: string;
} {
  const home = options.homedir ?? os.homedir();
  return {
    pluginDir: path.join(home, '.hermes', 'plugins', HERMES_PLUGIN_DIRNAME),
    configPath: path.join(home, '.hermes', 'config.yaml'),
  };
}

/**
 * True when the Hermes vault plugin is installed and enabled.
 */
export async function hermesVaultPluginInstalled(
  options: HomedirOptions = {},
): Promise<boolean> {
  const paths = hermesVaultPluginPaths(options);
  try {
    await fs.access(path.join(paths.pluginDir, '__init__.py'));
    const raw = await fs.readFile(paths.configPath, 'utf8');
    return raw.includes(HERMES_PLUGIN_DIRNAME);
  } catch {
    return false;
  }
}

/**
 * Install the Hermes middleware plugin and enable it in config.yaml.
 */
export async function installHermesVaultPlugin(
  options: HomedirOptions & { dryRun?: boolean } = {},
): Promise<SessionVaultInstallResult> {
  const paths = hermesVaultPluginPaths(options);
  if (options.dryRun) return { wrote: false, paths: [paths.pluginDir, paths.configPath] };

  const srcDir = path.join(hooksRoot(), 'hermes', HERMES_PLUGIN_DIRNAME);
  await fs.mkdir(paths.pluginDir, { recursive: true });
  let wrote = false;
  for (const name of ['plugin.yaml', '__init__.py']) {
    const from = path.join(srcDir, name);
    const to = path.join(paths.pluginDir, name);
    let content: string;
    try {
      content = await fs.readFile(from, 'utf8');
    } catch (err) {
      throw new KMindError(`Hermes vault plugin template missing: ${from}`, {
        category: 'ADAPTER_ERROR',
        severity: 'medium',
        retryable: false,
        suggestion: 'Rebuild @kmind/core so hooks are copied next to dist',
        cause: err,
      });
    }
    if (!(await fileEquals(to, content))) {
      await fs.writeFile(to, content, 'utf8');
      wrote = true;
    }
  }

  let existing = '';
  try {
    existing = await fs.readFile(paths.configPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  const next = enableHermesPlugin(existing, HERMES_PLUGIN_DIRNAME);
  if (next !== existing) {
    await fs.mkdir(path.dirname(paths.configPath), { recursive: true });
    await fs.writeFile(paths.configPath, next, 'utf8');
    wrote = true;
  }
  return { wrote, paths: [paths.pluginDir, paths.configPath] };
}

/**
 * Remove the Hermes vault plugin and its enabled entry.
 */
export async function uninstallHermesVaultPlugin(
  options: HomedirOptions & { dryRun?: boolean } = {},
): Promise<void> {
  if (options.dryRun) return;
  const paths = hermesVaultPluginPaths(options);
  await fs.rm(paths.pluginDir, { recursive: true, force: true });
  try {
    const raw = await fs.readFile(paths.configPath, 'utf8');
    const next = disableHermesPlugin(raw, HERMES_PLUGIN_DIRNAME);
    if (next !== raw) await fs.writeFile(paths.configPath, next, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

/**
 * Ensure `plugins.enabled` contains the KMind Hermes plugin name.
 */
export function enableHermesPlugin(raw: string, pluginName: string): string {
  const doc = YAML.parseDocument(raw.trim() ? raw : '{}\n');
  const plugins = doc.get('plugins');
  if (!plugins || typeof plugins !== 'object') {
    doc.set('plugins', { enabled: [pluginName], disabled: [] });
    return String(doc);
  }
  const enabled = doc.getIn(['plugins', 'enabled']);
  const list = yamlStringList(enabled);
  if (list.includes(pluginName)) return raw.endsWith('\n') || !raw ? raw || String(doc) : `${raw}\n`;
  doc.setIn(['plugins', 'enabled'], [...list, pluginName]);
  return String(doc);
}

function yamlStringList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (YAML.isSeq(value)) {
    return value.items.map((item) =>
      String(YAML.isScalar(item) ? item.value : item),
    );
  }
  return [];
}

/**
 * Drop the KMind Hermes plugin from `plugins.enabled`.
 */
export function disableHermesPlugin(raw: string, pluginName: string): string {
  if (!raw.includes(pluginName)) return raw;
  const doc = YAML.parseDocument(raw);
  const enabled = doc.getIn(['plugins', 'enabled']);
  const list = yamlStringList(enabled);
  if (list.length === 0 && !YAML.isSeq(enabled) && !Array.isArray(enabled)) return raw;
  doc.setIn(
    ['plugins', 'enabled'],
    list.filter((name) => name !== pluginName),
  );
  return String(doc);
}

/** Cordis plugin name written for DeepSeek Harness. */
export const DSH_VAULT_PLUGIN_NAME = DSH_PLUGIN_ENTRY;

/**
 * Profile-local DSH plugin paths. `patchPath` is the cordis patch file.
 */
export function dshVaultPluginPaths(patchPath: string): {
  pluginDir: string;
  entryPath: string;
} {
  const profileDir = path.dirname(patchPath);
  return {
    pluginDir: path.join(profileDir, DSH_PLUGIN_DIRNAME),
    entryPath: path.join(profileDir, DSH_PLUGIN_DIRNAME, 'index.mjs'),
  };
}

/**
 * True when the DSH vault plugin file is present.
 */
export async function dshVaultPluginInstalled(patchPath: string): Promise<boolean> {
  try {
    await fs.access(dshVaultPluginPaths(patchPath).entryPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Copy the DSH vault-injecting MCP bridge into the profile directory.
 */
export async function installDshVaultPlugin(
  patchPath: string,
  options: { dryRun?: boolean } = {},
): Promise<SessionVaultInstallResult> {
  const paths = dshVaultPluginPaths(patchPath);
  if (options.dryRun) return { wrote: false, paths: [paths.entryPath] };
  const from = path.join(hooksRoot(), 'dsh', DSH_PLUGIN_DIRNAME, 'index.mjs');
  let content: string;
  try {
    content = await fs.readFile(from, 'utf8');
  } catch (err) {
    throw new KMindError(`DSH vault plugin template missing: ${from}`, {
      category: 'ADAPTER_ERROR',
      severity: 'medium',
      retryable: false,
      suggestion: 'Rebuild @kmind/core so hooks are copied next to dist',
      cause: err,
    });
  }
  await fs.mkdir(paths.pluginDir, { recursive: true });
  const wrote = !(await fileEquals(paths.entryPath, content));
  if (wrote) await fs.writeFile(paths.entryPath, content, 'utf8');
  return { wrote, paths: [paths.entryPath] };
}

/**
 * Remove the profile-local DSH vault plugin.
 */
export async function uninstallDshVaultPlugin(
  patchPath: string,
  options: { dryRun?: boolean } = {},
): Promise<void> {
  if (options.dryRun) return;
  await fs.rm(dshVaultPluginPaths(patchPath).pluginDir, {
    recursive: true,
    force: true,
  });
}

/**
 * Resolve the DSH cordis patch path for a home/profile.
 */
export function dshPatchPath(options: HomedirOptions = {}): string {
  return expandUserPath('~/.dsh/profiles/{profile}/cordis.patch.yml', options);
}

async function fileEquals(filePath: string, expected: string): Promise<boolean> {
  try {
    const current = await fs.readFile(filePath, 'utf8');
    return current === expected;
  } catch {
    return false;
  }
}
