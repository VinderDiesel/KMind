import { promises as fs } from 'node:fs';
import YAML from 'yaml';
import {
  PlatformScheduleEntrySchema,
  type KMindConfig,
} from '@kmind/shared';
import type { Vault } from '../storage/vault.js';

/**
 * Load vault config, migrating the legacy `adapters:` schedule block to
 * `platforms:` (keys = platform descriptor ids) in one pass.
 *
 * The config schema dropped `adapters`; when raw `config.yaml` still carries
 * it, entries are copied into `platforms` (existing platform keys win), the
 * legacy key is dropped, and the file is rewritten — so migration happens
 * exactly once. Invalid legacy entries are skipped; a failed write-back never
 * blocks the caller (the in-memory migrated config is still returned).
 */
export async function loadScheduleConfig(vault: Vault): Promise<KMindConfig> {
  let legacy: Record<string, unknown> | undefined;
  try {
    const raw = YAML.parse(
      await fs.readFile(vault.configPath, 'utf8'),
    ) as Record<string, unknown> | null;
    const adapters = raw?.adapters;
    if (adapters && typeof adapters === 'object' && !Array.isArray(adapters)) {
      legacy = adapters as Record<string, unknown>;
    }
  } catch {
    legacy = undefined;
  }
  const config = await vault.getConfig();
  if (!legacy) return config;

  for (const [name, entry] of Object.entries(legacy)) {
    if (name in config.platforms) continue;
    const parsed = PlatformScheduleEntrySchema.safeParse(entry);
    if (parsed.success) config.platforms[name] = parsed.data;
  }
  try {
    // saveConfig serializes the parsed schema, which no longer has `adapters`.
    await vault.saveConfig(config);
  } catch {
    /* keep migrated in-memory config even if the write-back fails */
  }
  return config;
}
