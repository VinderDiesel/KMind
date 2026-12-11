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
  type AssetTypeRegistry,
  type Vault,
  type Adapter,
} from '@kmind/core';
import { ClaudeCodeAdapter } from '@kmind/adapter-claude-code';
import { CursorAdapter } from '@kmind/adapter-cursor';
import { QoderAdapter } from '@kmind/adapter-qoder';
import { CodexAdapter } from '@kmind/adapter-codex';
import { KiroAdapter } from '@kmind/adapter-kiro';
import { KMindError } from '@kmind/shared';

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
