import { constants as fsConstants, promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { doctorPlatform } from '../platforms/doctor.js';
import { isMachineLocalKmindEntry } from '../platforms/mcp-entry.js';
import { ensureVaultIndex } from '../storage/ensure-index.js';
import { MarkdownStore } from '../storage/markdown-store.js';
import { findProjectVault } from '../storage/resolve-vault.js';
import { SqliteStore } from '../storage/sqlite-store.js';
import { createVault } from '../storage/vault.js';

export type AgentHealthCode =
  | 'cli_not_on_path'
  | 'mcp_entry_machine_local'
  | 'global_vault_mispin'
  | 'session_vault_locator_missing'
  | 'index_missing'
  | 'project_vault_missing';

export interface AgentHealthIssue {
  code: AgentHealthCode;
  message: string;
  fix: string;
}

export interface AgentHealthReport {
  ok: boolean;
  diagnosedAt: string;
  repoRoot: string;
  issues: AgentHealthIssue[];
}

export interface CollectAgentHealthOptions {
  cwd?: string;
  homedir?: string;
  platform?: string;
  pathEnv?: string;
  now?: () => Date;
}

const PROJECT_MCP_FILES = [
  path.join('.cursor', 'mcp.json'),
  '.mcp.json',
  path.join('.trae', 'mcp.json'),
];

const MAPPED_DOCTOR_CODES = new Set([
  'global_vault_mispin',
  'session_vault_locator_missing',
  'cursor_vault_hook_missing',
  'mcp_entry_machine_local',
]);

const AgentHealthReportSchema = z.object({
  ok: z.boolean(),
  diagnosedAt: z.string(),
  repoRoot: z.string(),
  issues: z.array(
    z.object({
      code: z.string(),
      message: z.string(),
      fix: z.string(),
    }),
  ),
});

/**
 * One-shot diagnosis for Agents when KMind is missing or misconfigured.
 */
export async function collectAgentHealth(
  options: CollectAgentHealthOptions = {},
): Promise<AgentHealthReport> {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const repoRoot = (await findGitRoot(cwd)) ?? cwd;
  const platform = options.platform?.trim() || 'cursor';
  const issues: AgentHealthIssue[] = [];

  const vaultRoot = await findProjectVault(cwd);
  if (!vaultRoot) {
    issues.push({
      code: 'project_vault_missing',
      message: 'Repository has no .kmind-knowledge/config.yaml',
      fix: 'kmind setup',
    });
  }

  const pathEnv = options.pathEnv ?? process.env.PATH ?? '';
  if (!(await kmindOnPath(pathEnv))) {
    issues.push({
      code: 'cli_not_on_path',
      message: 'kmind is not on PATH',
      fix: '按 README「Agent 一句话安装或更新」安装，使 `kmind` 可执行',
    });
  }

  const machineLocal = await findMachineLocalProjectMcp(repoRoot);
  if (machineLocal) {
    issues.push({
      code: 'mcp_entry_machine_local',
      message: `Project MCP ${machineLocal} launches a machine-local path`,
      fix: fixFor('mcp_entry_machine_local', platform),
    });
  }

  if (options.platform) {
    try {
      const report = await doctorPlatform(options.platform, {
        homedir: options.homedir,
        repoRoot,
        skipVerifyCommand: true,
      });
      for (const check of report.checks) {
        if (check.ok || !MAPPED_DOCTOR_CODES.has(check.code)) continue;
        const code: AgentHealthCode =
          check.code === 'cursor_vault_hook_missing'
            ? 'session_vault_locator_missing'
            : (check.code as AgentHealthCode);
        if (issues.some((issue) => issue.code === code)) {
          continue;
        }
        issues.push({
          code,
          message: check.message,
          fix: fixFor(code, platform),
        });
      }
    } catch {
      /* unknown platform: skip mapping, keep other issues */
    }
  }

  if (vaultRoot) {
    await tryEnsureVaultIndex(vaultRoot);
    if (await indexMissing(vaultRoot)) {
      issues.push({
        code: 'index_missing',
        message: 'Markdown cards exist but the SQLite index has 0 assets',
        fix: '运行时自动重建；失败时 `kmind --vault .kmind-knowledge reindex`',
      });
    }
  }

  return {
    ok: issues.length === 0,
    diagnosedAt: (options.now ?? (() => new Date()))().toISOString(),
    repoRoot,
    issues,
  };
}

function fixFor(code: AgentHealthCode, platform: string): string {
  switch (code) {
    case 'mcp_entry_machine_local':
      return `kmind setup agent ${platform} --project-path .`;
    case 'global_vault_mispin':
    case 'session_vault_locator_missing':
      return `kmind setup agent ${platform}`;
    case 'cli_not_on_path':
      return '按 README「Agent 一句话安装或更新」安装，使 `kmind` 可执行';
    case 'index_missing':
      return '运行时自动重建；失败时 `kmind --vault .kmind-knowledge reindex`';
    case 'project_vault_missing':
      return 'kmind setup';
  }
}

async function kmindOnPath(pathEnv: string): Promise<boolean> {
  const names =
    process.platform === 'win32' ? ['kmind.cmd', 'kmind.exe', 'kmind'] : ['kmind'];
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      try {
        const filePath = path.join(dir, name);
        const stat = await fs.stat(filePath);
        if (!stat.isFile()) continue;
        if (process.platform !== 'win32') {
          await fs.access(filePath, fsConstants.X_OK);
        }
        return true;
      } catch {
        /* try next */
      }
    }
  }
  return false;
}

async function tryEnsureVaultIndex(vaultRoot: string): Promise<void> {
  const vault = createVault(vaultRoot);
  const store = new SqliteStore(vault.indexPath);
  try {
    await store.migrate();
    await ensureVaultIndex(vault, store);
  } catch {
    /* diagnosis still reports index_missing if rebuild fails */
  } finally {
    store.close();
  }
}

async function findMachineLocalProjectMcp(
  repoRoot: string,
): Promise<string | null> {
  for (const rel of PROJECT_MCP_FILES) {
    const mcpPath = path.join(repoRoot, rel);
    try {
      const parsed = JSON.parse(await fs.readFile(mcpPath, 'utf8')) as {
        mcpServers?: Record<string, unknown>;
      };
      if (isMachineLocalKmindEntry(parsed.mcpServers?.kmind)) return mcpPath;
    } catch {
      /* missing or unreadable */
    }
  }
  return null;
}

async function indexMissing(vaultRoot: string): Promise<boolean> {
  const vault = createVault(vaultRoot);
  const md = new MarkdownStore(vault.knowledgeDir);
  let markdownCount = 0;
  try {
    markdownCount = (await md.list()).length;
  } catch {
    markdownCount = 0;
  }
  if (markdownCount === 0) return false;

  const store = new SqliteStore(vault.indexPath);
  try {
    await store.migrate();
    return (await store.countAssets()) === 0;
  } catch {
    return true;
  } finally {
    store.close();
  }
}

/**
 * Absolute path of the machine-local circuit breaker file.
 */
export function agentHealthFilePath(vaultRoot: string): string {
  return path.join(vaultRoot, 'run', 'agent-health.json');
}

/**
 * Read the circuit breaker file. Missing, corrupt, or incomplete JSON returns null.
 */
export async function readAgentHealthFile(
  vaultRoot: string,
): Promise<AgentHealthReport | null> {
  try {
    const raw = await fs.readFile(agentHealthFilePath(vaultRoot), 'utf8');
    const parsed: unknown = JSON.parse(raw);
    const result = AgentHealthReportSchema.safeParse(parsed);
    if (!result.success) return null;
    return result.data as AgentHealthReport;
  } catch {
    return null;
  }
}

/**
 * Persist an unhealthy (or healthy) agent health report under `run/`.
 */
export async function writeAgentHealthFile(
  vaultRoot: string,
  report: AgentHealthReport,
): Promise<void> {
  const filePath = agentHealthFilePath(vaultRoot);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
}

/**
 * Remove the circuit breaker file if present.
 */
export async function clearAgentHealthFile(vaultRoot: string): Promise<void> {
  try {
    await fs.unlink(agentHealthFilePath(vaultRoot));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') throw err;
  }
}

async function findGitRoot(cwd: string): Promise<string | null> {
  let dir = path.resolve(cwd);
  for (;;) {
    try {
      await fs.access(path.join(dir, '.git'));
      return dir;
    } catch {
      /* keep walking */
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}
