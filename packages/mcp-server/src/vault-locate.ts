import path from 'node:path';
import { promises as fs } from 'node:fs';
import {
  findProjectVault,
  PROJECT_VAULT_DIRNAME,
} from '@kmind/core';

/** Query/write tools that must target a project vault when session locate fails. */
export const PROJECT_VAULT_TOOLS = new Set([
  'kmind_pack',
  'kmind_search',
  'kmind_get',
  'kmind_related',
  'kmind_coverage',
  'kmind_status',
  'kmind_capture_suggest',
  'kmind_capture',
  'kmind_capture_propose',
  'kmind_capture_commit',
]);

export type LocateMode = 'roots' | 'explicit' | 'pin' | 'cwd' | 'unresolved';

export function isPersonalOnlyCall(
  name: string,
  args: Record<string, unknown>,
): boolean {
  if (name.startsWith('kmind_experience_')) return true;
  if (args.scope === 'personal') return true;
  if (typeof args.project === 'string' && args.project.trim() === 'personal') {
    return true;
  }
  return false;
}

export function toolNeedsProjectVault(
  name: string,
  args: Record<string, unknown>,
): boolean {
  return PROJECT_VAULT_TOOLS.has(name) && !isPersonalOnlyCall(name, args);
}

async function hasVaultConfig(vaultRoot: string): Promise<boolean> {
  try {
    await fs.access(path.join(vaultRoot, 'config.yaml'));
    return true;
  } catch {
    return false;
  }
}

/**
 * Accept an absolute project root or that project's `.kmind-knowledge` directory.
 * Relative paths are rejected so a daemon cwd cannot be guessed into a vault.
 */
export async function resolveExplicitProjectVault(
  input: string,
): Promise<string> {
  const raw = input.trim();
  if (!raw || !path.isAbsolute(raw)) {
    throw new Error(
      'vaultPath 必须是绝对路径：项目根目录，或该项目的 .kmind-knowledge',
    );
  }
  const resolved = path.resolve(raw);
  if (
    path.basename(resolved) === PROJECT_VAULT_DIRNAME &&
    (await hasVaultConfig(resolved))
  ) {
    return resolved;
  }
  const nested = path.join(resolved, PROJECT_VAULT_DIRNAME);
  if (await hasVaultConfig(nested)) return nested;
  const found = await findProjectVault(resolved);
  if (found) return found;
  throw new Error(
    `vaultPath 不是项目知识库：${resolved}。请传入项目根目录或其中的 .kmind-knowledge`,
  );
}

export function missingVaultPathError(): {
  error: 'vault_path_required';
  suggestion: string;
  repair: { retryOnceWithVaultPath: true; fix: string };
} {
  return {
    error: 'vault_path_required',
    suggestion:
      '当前会话没有定位到项目知识库。请传入 vaultPath（项目根目录或该项目的 .kmind-knowledge 绝对路径）。共享宿主的进程目录不能当作会话项目。',
    repair: {
      retryOnceWithVaultPath: true,
      fix: 'kmind setup agent <platform>',
    },
  };
}
