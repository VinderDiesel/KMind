import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

/** Project-scoped vault directory name (committed under the git repo). */
export const PROJECT_VAULT_DIRNAME = '.kmind-knowledge';

export interface ResolveVaultRootOptions {
  /** Explicit `--vault` path; wins over discovery. */
  explicit?: string;
  /** Start directory for upward search (default: process.cwd()). */
  cwd?: string;
}

export interface ResolvePersonalVaultOptions {
  /** Explicit `--vault` path; wins over discovery. */
  explicit?: string;
  /** Override env (tests). */
  env?: NodeJS.ProcessEnv;
  /** Override platform (tests). */
  platform?: NodeJS.Platform;
  /** Override home directory (tests). */
  homedir?: string;
}

/**
 * Cross-platform default path for the personal (global) experience vault.
 *
 * - darwin: `~/.kmind`
 * - linux: `$XDG_DATA_HOME/kmind` or `~/.local/share/kmind`
 * - win32: `%LOCALAPPDATA%\kmind`
 * - env: `KMIND_PERSONAL_VAULT` or `KMIND_HOME` override
 */
export function defaultPersonalVaultPath(
  options: Omit<ResolvePersonalVaultOptions, 'explicit'> = {},
): string {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const home = options.homedir ?? os.homedir();

  const personalEnv = env.KMIND_PERSONAL_VAULT?.trim();
  if (personalEnv) return path.resolve(personalEnv);

  const homeEnv = env.KMIND_HOME?.trim();
  if (homeEnv) return path.resolve(homeEnv);

  if (platform === 'darwin') {
    return path.join(home, '.kmind');
  }
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA?.trim();
    if (local) return path.join(local, 'kmind');
    return path.join(home, 'AppData', 'Local', 'kmind');
  }

  const xdg = env.XDG_DATA_HOME?.trim();
  if (xdg) return path.join(xdg, 'kmind');
  return path.join(home, '.local', 'share', 'kmind');
}

/**
 * Resolve personal vault root with legacy `~/.kmind` compatibility.
 * If the OS-preferred path has no config yet but `~/.kmind/config.yaml` exists,
 * keep using the legacy path so existing installs are not orphaned.
 */
export async function resolvePersonalVaultRoot(
  options: ResolvePersonalVaultOptions = {},
): Promise<string> {
  if (options.explicit !== undefined && options.explicit !== '') {
    return path.resolve(options.explicit);
  }

  const preferred = defaultPersonalVaultPath(options);
  const home = options.homedir ?? os.homedir();
  const legacy = path.join(home, '.kmind');

  if (path.resolve(preferred) !== path.resolve(legacy)) {
    const legacyExists = await pathHasConfig(legacy);
    if (legacyExists) {
      const preferredExists = await pathHasConfig(preferred);
      if (!preferredExists) return legacy;
    }
  }

  return preferred;
}

/**
 * Resolve vault root: explicit path → nearest `.kmind-knowledge/` → personal default.
 */
export async function resolveVaultRoot(
  options: ResolveVaultRootOptions = {},
): Promise<string> {
  const cwd = options.cwd ?? process.cwd();
  if (options.explicit !== undefined && options.explicit !== '') {
    return path.resolve(cwd, options.explicit);
  }
  const project = await findProjectVault(cwd);
  if (project) return project;
  return resolvePersonalVaultRoot();
}

/**
 * Walk upward from cwd looking for `.kmind-knowledge/config.yaml`.
 */
export async function findProjectVault(cwd: string): Promise<string | null> {
  let dir = path.resolve(cwd);
  for (;;) {
    const candidate = path.join(dir, PROJECT_VAULT_DIRNAME);
    try {
      await fs.access(path.join(candidate, 'config.yaml'));
      return candidate;
    } catch {
      /* keep walking */
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/**
 * Path where `kmind init --project` should create the vault (repo root + dirname).
 */
export function projectVaultPath(repoRoot: string): string {
  return path.join(path.resolve(repoRoot), PROJECT_VAULT_DIRNAME);
}

async function pathHasConfig(root: string): Promise<boolean> {
  try {
    await fs.access(path.join(root, 'config.yaml'));
    return true;
  } catch {
    return false;
  }
}
