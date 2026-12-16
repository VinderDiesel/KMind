import path from 'node:path';
import os from 'node:os';

export interface HomedirOptions {
  homedir?: string;
  /** Substituted for a `{profile}` placeholder in descriptor paths (default `desktop`). */
  profile?: string;
}

/** Profile used when a descriptor path contains `{profile}` but none was passed. */
export const DEFAULT_PLATFORM_PROFILE = 'desktop';

/**
 * Resolve `~` / `~/…` against an injectable home directory, and substitute a
 * `{profile}` placeholder (multi-profile platforms such as DeepSeek Harness).
 */
export function expandUserPath(
  input: string,
  options: HomedirOptions = {},
): string {
  const home = options.homedir ?? os.homedir();
  const withProfile = input.includes('{profile}')
    ? input.replaceAll('{profile}', options.profile ?? DEFAULT_PLATFORM_PROFILE)
    : input;
  const trimmed = withProfile.trim();
  if (trimmed === '~') return home;
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(home, trimmed.slice(2));
  }
  return path.resolve(trimmed);
}

/**
 * Personal KMind root used for platforms overlays + plugin ledger.
 */
export function kmindHomeDir(options: HomedirOptions = {}): string {
  return path.join(options.homedir ?? os.homedir(), '.kmind');
}
