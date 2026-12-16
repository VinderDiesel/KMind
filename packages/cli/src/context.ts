import {
  createVault,
  resolveVaultRoot,
  resolvePersonalVaultRoot,
  PROJECT_VAULT_DIRNAME,
  SqliteStore,
  OntologyRegistry,
  OntologyEvolver,
  loadOntology,
  createAssetTypeRegistry,
  createQueryEngine,
  createScopedQueryEngine,
  type AssetTypeRegistry,
  type Vault,
  type Adapter,
  type QueryEngine,
  type SearchScope,
} from '@kmind/core';
import { ClaudeCodeAdapter } from '@kmind/adapter-claude-code';
import { CursorAdapter } from '@kmind/adapter-cursor';
import { QoderAdapter } from '@kmind/adapter-qoder';
import { CodexAdapter } from '@kmind/adapter-codex';
import { KiroAdapter } from '@kmind/adapter-kiro';
import { KMindError } from '@kmind/shared';
import { promises as fs } from 'node:fs';
import path from 'node:path';

export interface AppContext {
  vault: Vault;
  store: SqliteStore;
  registry: OntologyRegistry;
  evolver: OntologyEvolver;
  assetTypes: AssetTypeRegistry;
  adapters: Adapter[];
  json: boolean;
  /** personal | project | explicit */
  vaultScope: 'personal' | 'project' | 'explicit';
}

export interface ScopeContext {
  project?: AppContext;
  personal?: AppContext;
  engine: QueryEngine;
  personalVaultAvailable: boolean;
  scope: SearchScope | 'explicit';
}

/**
 * Resolve vault and open sqlite; throws CONFIG_ERROR if missing unless allowMissing.
 * Vault root: `--vault` → nearest `.kmind-knowledge/` → personal default
 * (darwin `~/.kmind`, linux XDG, win32 LOCALAPPDATA).
 * Pass `personal: true` to force the personal experience vault.
 */
export async function resolveContext(options: {
  vault?: string;
  json?: boolean;
  allowMissing?: boolean;
  cwd?: string;
  /** Force personal (global) vault; ignores project `.kmind-knowledge/`. */
  personal?: boolean;
}): Promise<AppContext> {
  let root: string;
  let vaultScope: AppContext['vaultScope'];
  if (options.vault) {
    root = await resolveVaultRoot({ explicit: options.vault, cwd: options.cwd });
    vaultScope = 'explicit';
  } else if (options.personal) {
    root = await resolvePersonalVaultRoot();
    vaultScope = 'personal';
  } else {
    root = await resolveVaultRoot({ cwd: options.cwd });
    vaultScope = root.split(/[/\\]/).includes(PROJECT_VAULT_DIRNAME)
      ? 'project'
      : 'personal';
  }
  const vault = createVault(root);
  const exists = await vault.exists();
  if (!exists && !options.allowMissing) {
    throw new KMindError('Vault not initialized', {
      category: 'CONFIG_ERROR',
      severity: 'high',
      retryable: false,
      suggestion: 'Run `kmind init` to create the vault first',
    });
  }
  if (!exists && options.allowMissing) {
    await vault.init();
  }
  const store = new SqliteStore(vault.indexPath);
  await store.migrate();
  const registry = new OntologyRegistry();
  registry.load(await loadOntology(vault.ontologyDir));
  const evolver = new OntologyEvolver(vault.ontologyDir, registry);
  const assetTypes = await createAssetTypeRegistry(vault.assetTypesDir);
  const adapters: Adapter[] = [
    new ClaudeCodeAdapter(),
    new CursorAdapter(),
    new QoderAdapter(),
    new CodexAdapter(),
    new KiroAdapter(),
  ];
  return {
    vault,
    store,
    registry,
    evolver,
    assetTypes,
    adapters,
    json: options.json ?? false,
    vaultScope,
  };
}

async function tryOpenPersonal(
  json: boolean,
): Promise<AppContext | undefined> {
  try {
    const root = await resolvePersonalVaultRoot();
    const vault = createVault(root);
    if (!(await vault.exists())) return undefined;
    const config = await vault.getConfig();
    if (config.experience?.enabled === false) return undefined;
    return resolveContext({ vault: root, json, personal: true });
  } catch {
    return undefined;
  }
}

async function findProjectVaultRoot(cwd?: string): Promise<string | null> {
  let dir = path.resolve(cwd ?? process.cwd());
  for (let i = 0; i < 12; i++) {
    const candidate = path.join(dir, PROJECT_VAULT_DIRNAME);
    try {
      await fs.access(path.join(candidate, 'config.yaml'));
      return candidate;
    } catch {
      /* continue */
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/**
 * Dual-vault recall context: project + personal fused engine (writes still use resolveContext).
 */
async function isPersonalVaultRoot(root: string): Promise<boolean> {
  try {
    const personalRoot = await resolvePersonalVaultRoot();
    return path.resolve(root) === path.resolve(personalRoot);
  } catch {
    return false;
  }
}

async function vaultLooksPersonal(vault: Vault): Promise<boolean> {
  try {
    const cfg = await vault.getConfig();
    return cfg.experience?.enabled !== false && Boolean(cfg.experience);
  } catch {
    return false;
  }
}

export async function resolveScopeContext(options: {
  vault?: string;
  json?: boolean;
  cwd?: string;
  /** all | project | personal — ignored when --vault explicit */
  scope?: SearchScope;
  /** Disable personal vault even when scope=all */
  noExperience?: boolean;
}): Promise<ScopeContext> {
  const json = options.json ?? false;

  // Explicit --vault: single vault only (still tag [E]/[P] correctly).
  if (options.vault) {
    const ctx = await resolveContext({
      vault: options.vault,
      json,
      cwd: options.cwd,
    });
    const personalPath = await isPersonalVaultRoot(ctx.vault.root);
    const isProjectDir = ctx.vault.root
      .split(/[/\\]/)
      .includes(PROJECT_VAULT_DIRNAME);
    const isPersonal =
      personalPath ||
      ctx.vaultScope === 'personal' ||
      (!isProjectDir && (await vaultLooksPersonal(ctx.vault)));
    const label: 'project' | 'personal' = isPersonal ? 'personal' : 'project';
    const engine = createScopedQueryEngine({
      ...(label === 'project'
        ? {
            project: {
              vault: ctx.vault,
              engine: createQueryEngine(ctx.vault, ctx.store),
              name: 'project' as const,
            },
          }
        : {
            personal: {
              vault: ctx.vault,
              engine: createQueryEngine(ctx.vault, ctx.store),
              name: 'personal' as const,
            },
          }),
      defaultScope: label,
    });
    return {
      project: label === 'project' ? ctx : undefined,
      personal: label === 'personal' ? ctx : undefined,
      engine,
      personalVaultAvailable: label === 'personal',
      scope: 'explicit',
    };
  }

  const projectRoot = await findProjectVaultRoot(options.cwd);

  // Peek project config for default search.scope when CLI did not pass --scope.
  let configScope: SearchScope = 'all';
  let peekedSearch:
    | {
        personalWeight?: number;
        rrfK?: number;
        personalMaxRatio?: number;
      }
    | undefined;
  if (projectRoot) {
    try {
      const peek = createVault(projectRoot);
      if (await peek.exists()) {
        const searchCfg = (await peek.getConfig()).search;
        peekedSearch = searchCfg;
        if (
          searchCfg?.scope === 'all' ||
          searchCfg?.scope === 'project' ||
          searchCfg?.scope === 'personal'
        ) {
          configScope = searchCfg.scope;
        }
      }
    } catch {
      /* keep all */
    }
  }
  const requested = options.scope ?? configScope;

  // Always open available holders; ScopedQueryEngine filters by scope so
  // `--scope all` can override a config default of `project` (MCP parity).
  let project: AppContext | undefined;
  if (projectRoot) {
    project = await resolveContext({
      vault: projectRoot,
      json,
      cwd: options.cwd,
    });
  }

  let personal: AppContext | undefined;
  if (!options.noExperience) {
    personal = await tryOpenPersonal(json);
  }

  if (requested === 'project' && !project) {
    throw new KMindError('No project vault (.kmind-knowledge) in this directory', {
      category: 'CONFIG_ERROR',
      severity: 'medium',
      retryable: false,
      suggestion:
        'cd into a repo with `.kmind-knowledge/` or use `--scope all` / `--scope personal`',
    });
  }

  if (requested === 'personal' && !personal) {
    throw new KMindError('Personal vault not available', {
      category: 'CONFIG_ERROR',
      severity: 'medium',
      retryable: false,
      suggestion:
        'Run `kmind experience init` or use `--scope all` / `--scope project`',
    });
  }

  if (!project && !personal) {
    throw new KMindError('Vault not initialized', {
      category: 'CONFIG_ERROR',
      severity: 'high',
      retryable: false,
      suggestion:
        'Run `kmind experience init` (personal) or `kmind init --project` in a repo',
    });
  }

  const searchCfg = project
    ? (await project.vault.getConfig()).search
    : peekedSearch;

  const engine = createScopedQueryEngine({
    project: project
      ? {
          vault: project.vault,
          engine: createQueryEngine(project.vault, project.store),
          name: 'project',
        }
      : undefined,
    personal: personal
      ? {
          vault: personal.vault,
          engine: createQueryEngine(personal.vault, personal.store),
          name: 'personal',
        }
      : undefined,
    personalWeight: searchCfg?.personalWeight,
    rrfK: searchCfg?.rrfK,
    personalMaxRatio: searchCfg?.personalMaxRatio,
    defaultScope: requested,
  });

  return {
    project,
    personal,
    engine,
    personalVaultAvailable: Boolean(personal),
    scope: requested,
  };
}
