import { promises as fs } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { KMindConfigSchema, type KMindConfig, KMindError } from '@kmind/shared';
import {
  defaultPersonalVaultPath,
  PROJECT_VAULT_DIRNAME,
} from './resolve-vault.js';
import { DEFAULT_ONTOLOGY } from '../ontology/default-ontology.js';

export interface Vault {
  readonly root: string;
  readonly knowledgeDir: string;
  readonly rawDir: string;
  readonly ontologyDir: string;
  /** ADR-001: vault overlays for asset type defs (YAML/JSON). */
  readonly assetTypesDir: string;
  readonly indexPath: string;
  readonly configPath: string;
  readonly auditDir: string;

  init(): Promise<void>;
  exists(): Promise<boolean>;
  getConfig(): Promise<KMindConfig>;
  saveConfig(config: KMindConfig): Promise<void>;
}

/**
 * Create a Vault rooted at the given path
 * (default: cross-platform personal vault via `defaultPersonalVaultPath`).
 */
export function createVault(root?: string): Vault {
  const vaultRoot = root ?? defaultPersonalVaultPath();
  return new VaultImpl(vaultRoot);
}

class VaultImpl implements Vault {
  readonly knowledgeDir: string;
  readonly rawDir: string;
  readonly ontologyDir: string;
  readonly assetTypesDir: string;
  readonly indexPath: string;
  readonly configPath: string;
  readonly auditDir: string;

  constructor(readonly root: string) {
    this.knowledgeDir = path.join(root, 'knowledge');
    this.rawDir = path.join(root, 'raw');
    this.ontologyDir = path.join(root, 'ontology');
    this.assetTypesDir = path.join(root, 'asset-types');
    this.indexPath = path.join(root, 'index.db');
    this.configPath = path.join(root, 'config.yaml');
    this.auditDir = path.join(root, 'audit');
  }

  async exists(): Promise<boolean> {
    try {
      await fs.access(this.configPath);
      return true;
    } catch {
      return false;
    }
  }

  async init(): Promise<void> {
    await fs.mkdir(this.knowledgeDir, { recursive: true });
    await fs.mkdir(path.join(this.rawDir, 'sessions'), { recursive: true });
    await fs.mkdir(path.join(this.rawDir, 'manual'), { recursive: true });
    await fs.mkdir(this.ontologyDir, { recursive: true });
    await fs.mkdir(this.assetTypesDir, { recursive: true });
    await fs.mkdir(this.auditDir, { recursive: true });
    await fs.mkdir(path.join(this.root, 'diagnostics'), { recursive: true });

    if (!(await this.exists())) {
      const config = KMindConfigSchema.parse({
        version: '0.1.0',
        vaultPath:
          path.basename(this.root) === PROJECT_VAULT_DIRNAME
            ? PROJECT_VAULT_DIRNAME
            : this.root,
      });
      await this.saveConfig(config);
    }

    const ontologyPath = path.join(this.ontologyDir, 'ontology.yaml');
    try {
      await fs.access(ontologyPath);
    } catch {
      await fs.writeFile(ontologyPath, DEFAULT_ONTOLOGY, 'utf8');
    }

    const taxonomyPath = path.join(this.root, 'taxonomy.yaml');
    try {
      await fs.access(taxonomyPath);
    } catch {
      await fs.writeFile(
        taxonomyPath,
        'version: "1"\nlanguages: []\n',
        'utf8',
      );
    }

    const gitignorePath = path.join(this.root, '.gitignore');
    try {
      await fs.access(gitignorePath);
    } catch {
      await fs.writeFile(
        gitignorePath,
        [
          'raw/',
          'index.db',
          'index/',
          'audit/',
          'diagnostics/',
          '*.db',
          '.DS_Store',
          '',
        ].join('\n'),
        'utf8',
      );
    }
  }

  async getConfig(): Promise<KMindConfig> {
    try {
      const raw = await fs.readFile(this.configPath, 'utf8');
      return KMindConfigSchema.parse(YAML.parse(raw));
    } catch (cause) {
      throw new KMindError('Failed to read vault config', {
        category: 'CONFIG_ERROR',
        severity: 'high',
        retryable: false,
        suggestion: 'Run kmind init to create config.yaml',
        cause,
      });
    }
  }

  async saveConfig(config: KMindConfig): Promise<void> {
    const parsed = KMindConfigSchema.parse(config);
    await fs.writeFile(this.configPath, YAML.stringify(parsed), 'utf8');
  }
}
