import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  KMindError,
  PluginLedgerEntrySchema,
  PluginLedgerSchema,
  type PluginLedger,
  type PluginLedgerEntry,
} from '@kmind/shared';
import { kmindHomeDir, type HomedirOptions } from './paths.js';

/**
 * Absolute path to `~/.kmind/plugins.json`.
 */
export function pluginLedgerPath(options: HomedirOptions = {}): string {
  return path.join(kmindHomeDir(options), 'plugins.json');
}

/**
 * Load install ledger (empty default when missing).
 */
export async function loadPluginLedger(
  options: HomedirOptions = {},
): Promise<PluginLedger> {
  const file = pluginLedgerPath(options);
  try {
    const raw = await fs.readFile(file, 'utf8');
    return PluginLedgerSchema.parse(JSON.parse(raw));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { version: '1', installed: {} };
    }
    if (err instanceof KMindError) throw err;
    throw new KMindError(`Invalid plugins.json: ${file}`, {
      category: 'CONFIG_ERROR',
      severity: 'medium',
      retryable: false,
      suggestion: 'Fix or delete ~/.kmind/plugins.json then reinstall',
      cause: err,
    });
  }
}

/**
 * Persist install ledger.
 */
export async function savePluginLedger(
  ledger: PluginLedger,
  options: HomedirOptions = {},
): Promise<void> {
  const parsed = PluginLedgerSchema.parse(ledger);
  const file = pluginLedgerPath(options);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
}

/**
 * Upsert one platform entry in the ledger.
 */
export async function upsertPluginLedgerEntry(
  entry: PluginLedgerEntry,
  options: HomedirOptions = {},
): Promise<PluginLedger> {
  const parsedEntry = PluginLedgerEntrySchema.parse(entry);
  const ledger = await loadPluginLedger(options);
  const next: PluginLedger = {
    version: '1',
    installed: { ...ledger.installed, [parsedEntry.id]: parsedEntry },
  };
  await savePluginLedger(next, options);
  return next;
}

/**
 * Remove one platform entry from the ledger.
 */
export async function removePluginLedgerEntry(
  id: string,
  options: HomedirOptions = {},
): Promise<PluginLedger> {
  const ledger = await loadPluginLedger(options);
  delete ledger.installed[id];
  await savePluginLedger(ledger, options);
  return ledger;
}
