import { promises as fs } from 'node:fs';
import path from 'node:path';
import { KMindError, type PlatformConfigFormat } from '@kmind/shared';
import {
  loadPluginLedger,
  removePluginLedgerEntry,
} from './ledger.js';
import {
  parseCordisLedgerKey,
  removeCordisPatchEntry,
  removeMcpKeys,
} from './merge-config.js';
import {
  RULES_SECTION_LEDGER_KEY,
  stripKmindSection,
} from './rules-section.js';
import type { HomedirOptions } from './paths.js';
import { getPlatformDescriptor } from './registry.js';
import { uninstallCursorVaultHook } from './cursor-hooks.js';
import {
  dshPatchPath,
  uninstallDshVaultPlugin,
  uninstallHermesVaultPlugin,
  uninstallQoderVaultHook,
} from './session-vault.js';

export interface UninstallPlatformOptions extends HomedirOptions {
  dryRun?: boolean;
}

export interface UninstallPlatformResult {
  id: string;
  dryRun: boolean;
  removedKeys: string[][];
  removedSkillDirs: string[];
  preservedOthers: boolean;
}

/**
 * Uninstall using ledger only — removes keys KMind wrote, leaves other servers.
 */
export async function uninstallPlatform(
  id: string,
  options: UninstallPlatformOptions = {},
): Promise<UninstallPlatformResult> {
  const ledger = await loadPluginLedger(options);
  const entry = ledger.installed[id];
  if (!entry) {
    throw new KMindError(`Platform not installed: ${id}`, {
      category: 'CONFIG_ERROR',
      severity: 'medium',
      retryable: false,
      suggestion: 'Run kmind plugin list to see installed platforms',
    });
  }

  let format: PlatformConfigFormat = 'json';
  try {
    const desc = await getPlatformDescriptor(id, options);
    format = desc.install.format;
  } catch {
    // Fall back to json if descriptor gone
  }

  const removedKeys: string[][] = [];
  for (const file of entry.files) {
    if (file.keysWritten.length === 0) continue;
    if (file.keysWritten.includes(RULES_SECTION_LEDGER_KEY)) {
      // Rule markdown file: strip only the marked KMind section, keep the rest.
      try {
        const raw = await fs.readFile(file.path, 'utf8');
        const { next, removed } = stripKmindSection(raw);
        if (removed && !options.dryRun) {
          await fs.writeFile(file.path, next, 'utf8');
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
    } else {
      const cordisId = parseCordisLedgerKey(file.keysWritten);
      if (cordisId) {
        await removeCordisPatchEntry(file.path, cordisId, {
          dryRun: options.dryRun,
        });
      } else {
        await removeMcpKeys(file.path, format, file.keysWritten, {
          dryRun: options.dryRun,
        });
      }
    }
    removedKeys.push(file.keysWritten);
  }

  const removedSkillDirs: string[] = [];
  if (!options.dryRun) {
    for (const skillsDir of entry.skillsDirs) {
      // Only remove kmind-* skill folders we may have copied, not the whole tree
      try {
        const entries = await fs.readdir(skillsDir, { withFileTypes: true });
        for (const e of entries) {
          if (!e.isDirectory()) continue;
          if (!e.name.startsWith('kmind-')) continue;
          await fs.rm(path.join(skillsDir, e.name), {
            recursive: true,
            force: true,
          });
        }
        removedSkillDirs.push(skillsDir);
      } catch {
        /* missing dir ok */
      }
    }
    if (id === 'cursor') {
      await uninstallCursorVaultHook(options);
    }
    if (id === 'qoder' || id === 'qoder-cn') {
      await uninstallQoderVaultHook(id, options);
    }
    if (id === 'hermes') {
      await uninstallHermesVaultPlugin(options);
    }
    if (id === 'deepseek-harness') {
      await uninstallDshVaultPlugin(dshPatchPath(options), options);
    }
    await removePluginLedgerEntry(id, options);
  }

  return {
    id,
    dryRun: Boolean(options.dryRun),
    removedKeys,
    removedSkillDirs,
    preservedOthers: true,
  };
}
