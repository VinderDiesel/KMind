import type { PlatformDescriptor, PluginLedgerEntry } from '@kmind/shared';
import { detectPlatform } from './detect.js';
import { loadPluginLedger } from './ledger.js';
import type { HomedirOptions } from './paths.js';
import { loadPlatformRegistry } from './registry.js';

export interface PlatformListRow {
  id: string;
  label: string;
  kind: PlatformDescriptor['install']['kind'];
  versionRange?: string;
  installed: boolean;
  detected: boolean;
  ledger?: PluginLedgerEntry;
}

/**
 * List builtin/overlay platforms with install + detect status.
 */
/**
 * List builtin/overlay platforms with install + detect status.
 * `skipVerifyCommand` avoids spawning verify subprocesses (UI poll routes).
 */
export async function listPlatforms(
  options: HomedirOptions & { skipVerifyCommand?: boolean } = {},
): Promise<PlatformListRow[]> {
  const descriptors = await loadPlatformRegistry(options);
  const ledger = await loadPluginLedger(options);
  const rows: PlatformListRow[] = [];
  for (const d of descriptors) {
    const detected = await detectPlatform(d, {
      ...options,
      skipVerifyCommand: options.skipVerifyCommand,
    });
    rows.push({
      id: d.id,
      label: d.label,
      kind: d.install.kind,
      versionRange: d.versionRange,
      installed: Boolean(ledger.installed[d.id]),
      detected: detected.detected,
      ledger: ledger.installed[d.id],
    });
  }
  return rows;
}
