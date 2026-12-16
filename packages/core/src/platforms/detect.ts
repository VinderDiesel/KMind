import { promises as fs } from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { KMindError, type PlatformDescriptor } from '@kmind/shared';
import { expandUserPath, type HomedirOptions } from './paths.js';

const execFileAsync = promisify(execFile);

const VERIFY_TIMEOUT_MS = 10_000;

export interface DetectResult {
  id: string;
  detected: boolean;
  reason?: string;
  code?: 'platform_not_found' | 'ok';
}

/**
 * Detect whether a platform looks installed (verify.command and/or key paths).
 * Returns a structured result; does not throw on "not found".
 * Pass `skipVerifyCommand: true` for UI/polling paths — only path existence
 * is checked, no subprocess is spawned.
 */
export async function detectPlatform(
  descriptor: PlatformDescriptor,
  options: HomedirOptions & {
    skipVerifyCommand?: boolean;
    repoRoot?: string;
  } = {},
): Promise<DetectResult> {
  const id = descriptor.id;

  // Project-level-only configs are not evidence of the platform itself;
  // detection relies on the global config path, sessions, or verify.command.
  if (descriptor.install.mcpConfigPath) {
    const mcpPath = expandUserPath(descriptor.install.mcpConfigPath, options);
    const mcpParent = path.dirname(mcpPath);
    if ((await pathExists(mcpPath)) || (await pathExists(mcpParent))) {
      return { id, detected: true, code: 'ok', reason: 'config_path_present' };
    }
  }

  // An already-written project MCP config (with repoRoot given) is direct
  // evidence the wiring works, even for descriptors without a global path.
  if (descriptor.install.projectMcpConfigPath && options.repoRoot) {
    const projectPath = path.join(
      path.resolve(options.repoRoot),
      descriptor.install.projectMcpConfigPath,
    );
    if (await pathExists(projectPath)) {
      return {
        id,
        detected: true,
        code: 'ok',
        reason: 'project_config_present',
      };
    }
  }

  for (const session of descriptor.sessions) {
    const globRoot = expandUserPath(
      session.glob.replace(/\/\*\*.*$/, '').replace(/\*.*$/, ''),
      options,
    );
    if (await pathExists(globRoot)) {
      return { id, detected: true, code: 'ok', reason: 'sessions_path_present' };
    }
  }

  if (options.skipVerifyCommand) {
    return {
      id,
      detected: false,
      code: 'platform_not_found',
      reason: 'no config/session paths under home (verify skipped)',
    };
  }

  const cmdOk = await runVerifyCommand(descriptor.verify.command);
  if (cmdOk) {
    return { id, detected: true, code: 'ok' };
  }

  return {
    id,
    detected: false,
    code: 'platform_not_found',
    reason: `verify failed and no config/session paths under home`,
  };
}

/**
 * Throw structured error when platform is not detected (for install).
 */
export function assertPlatformDetected(result: DetectResult): void {
  if (result.detected) return;
  throw new KMindError(`Platform not found: ${result.id}`, {
    category: 'ADAPTER_ERROR',
    severity: 'medium',
    retryable: false,
    suggestion:
      result.reason ??
      'Install the platform CLI or create its config directory, then retry',
  });
}

async function runVerifyCommand(command: string[]): Promise<boolean> {
  if (command.length === 0) return false;
  const [bin, ...args] = command;
  try {
    await execFileAsync(bin, args, {
      timeout: VERIFY_TIMEOUT_MS,
      windowsHide: true,
    });
    return true;
  } catch {
    try {
      await execFileAsync('which', [bin], {
        timeout: VERIFY_TIMEOUT_MS,
        windowsHide: true,
      });
      return true;
    } catch {
      return false;
    }
  }
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}
