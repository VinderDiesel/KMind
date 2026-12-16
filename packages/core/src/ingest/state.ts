import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  IngestStateSchema,
  ingestWatermarkKey,
  KMindError,
  type IngestState,
  type IngestWatermark,
} from '@kmind/shared';
import type { Vault } from '../storage/vault.js';

/**
 * Absolute path to vault-local ingest watermark file (under audit/, not git).
 */
export function ingestStatePath(vault: Vault): string {
  return path.join(vault.auditDir, 'ingest-state.json');
}

/**
 * Load ingest state; missing file → empty watermarks.
 */
export async function loadIngestState(vault: Vault): Promise<IngestState> {
  const file = ingestStatePath(vault);
  try {
    const raw = await fs.readFile(file, 'utf8');
    return IngestStateSchema.parse(JSON.parse(raw));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { version: '1', watermarks: {} };
    }
    throw new KMindError(`Invalid ingest-state.json: ${file}`, {
      category: 'CONFIG_ERROR',
      severity: 'medium',
      retryable: false,
      suggestion: 'Fix or delete audit/ingest-state.json then re-run ingest',
      cause: err,
    });
  }
}

/**
 * Persist ingest state under audit/.
 */
export async function saveIngestState(
  vault: Vault,
  state: IngestState,
): Promise<void> {
  const parsed = IngestStateSchema.parse(state);
  const file = ingestStatePath(vault);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
}

/**
 * Upsert one watermark and optionally stamp lastRunAt.
 */
export async function upsertIngestWatermark(
  vault: Vault,
  watermark: IngestWatermark,
  options: { touchLastRun?: boolean; now?: Date } = {},
): Promise<IngestState> {
  const state = await loadIngestState(vault);
  const key = ingestWatermarkKey(watermark.platform, watermark.sessionId);
  const now = (options.now ?? new Date()).toISOString();
  const next: IngestState = {
    version: '1',
    watermarks: {
      ...state.watermarks,
      [key]: { ...watermark, updatedAt: watermark.updatedAt || now },
    },
    lastRunAt: options.touchLastRun ? now : state.lastRunAt,
  };
  await saveIngestState(vault, next);
  return next;
}

/**
 * Read watermark for a platform session, if any.
 */
export async function getIngestWatermark(
  vault: Vault,
  platform: string,
  sessionId: string,
): Promise<IngestWatermark | undefined> {
  const state = await loadIngestState(vault);
  return state.watermarks[ingestWatermarkKey(platform, sessionId)];
}
