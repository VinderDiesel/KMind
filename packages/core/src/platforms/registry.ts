import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import {
  KMindError,
  PlatformDescriptorSchema,
  type PlatformDescriptor,
} from '@kmind/shared';
import { kmindHomeDir, type HomedirOptions } from './paths.js';

/**
 * Directory of shipped platform YAML descriptors.
 */
export function builtinsDir(): string {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), 'builtins');
}

/**
 * User overlay directory: `~/.kmind/platforms/*.yaml`.
 */
export function userPlatformsDir(options: HomedirOptions = {}): string {
  return path.join(kmindHomeDir(options), 'platforms');
}

async function loadYamlDescriptor(
  filePath: string,
): Promise<PlatformDescriptor> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (err) {
    throw new KMindError(`Failed to read platform descriptor: ${filePath}`, {
      category: 'CONFIG_ERROR',
      severity: 'medium',
      retryable: true,
      suggestion: 'Check file exists and is readable',
      cause: err,
    });
  }
  let parsed: unknown;
  try {
    parsed = YAML.parse(raw);
  } catch (err) {
    throw new KMindError(`Invalid YAML in platform descriptor: ${filePath}`, {
      category: 'CONFIG_ERROR',
      severity: 'medium',
      retryable: false,
      suggestion: 'Fix YAML syntax then retry',
      cause: err,
    });
  }
  const result = PlatformDescriptorSchema.safeParse(parsed);
  if (!result.success) {
    throw new KMindError(
      `Platform descriptor failed validation: ${filePath}`,
      {
        category: 'CONFIG_ERROR',
        severity: 'medium',
        retryable: false,
        suggestion: result.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; '),
      },
    );
  }
  return result.data;
}

async function loadDir(
  dir: string,
): Promise<Map<string, PlatformDescriptor>> {
  const out = new Map<string, PlatformDescriptor>();
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return out;
    throw err;
  }
  for (const e of entries) {
    if (!e.isFile()) continue;
    if (!e.name.endsWith('.yaml') && !e.name.endsWith('.yml')) continue;
    const desc = await loadYamlDescriptor(path.join(dir, e.name));
    out.set(desc.id, desc);
  }
  return out;
}

/**
 * Load builtin descriptors, then apply `~/.kmind/platforms` overrides (same id wins).
 */
export async function loadPlatformRegistry(
  options: HomedirOptions = {},
): Promise<PlatformDescriptor[]> {
  const builtins = await loadDir(builtinsDir());
  const overlays = await loadDir(userPlatformsDir(options));
  for (const [id, desc] of overlays) {
    builtins.set(id, desc);
  }
  return [...builtins.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Resolve one platform by id from the registry.
 */
export async function getPlatformDescriptor(
  id: string,
  options: HomedirOptions = {},
): Promise<PlatformDescriptor> {
  const all = await loadPlatformRegistry(options);
  const found = all.find((d) => d.id === id);
  if (!found) {
    throw new KMindError(`Unknown platform: ${id}`, {
      category: 'CONFIG_ERROR',
      severity: 'medium',
      retryable: false,
      suggestion: `Run kmind plugin list. Known: ${all.map((d) => d.id).join(', ') || '(none)'}`,
    });
  }
  return found;
}
