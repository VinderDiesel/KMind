import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  PERSONAL_SYNC_STATE_VERSION,
  PersonalSyncStateSchema,
  SyncQueueItemSchema,
  type PersonalSyncState,
  type SyncQueueItem,
} from '@kmind/shared';
import type { Vault } from '../storage/vault.js';

/**
 * Path for personal sync state JSON under audit/.
 */
export function personalSyncStatePath(vault: Vault): string {
  return path.join(vault.auditDir, 'personal-sync-state.json');
}

/**
 * Path for sync retry queue JSONL under audit/.
 */
export function personalSyncQueuePath(vault: Vault): string {
  return path.join(vault.auditDir, 'personal-sync-queue.jsonl');
}

/**
 * Load sync state (empty default when missing).
 */
export async function loadPersonalSyncState(
  vault: Vault,
): Promise<PersonalSyncState> {
  try {
    const raw = await fs.readFile(personalSyncStatePath(vault), 'utf8');
    return PersonalSyncStateSchema.parse(JSON.parse(raw));
  } catch {
    return PersonalSyncStateSchema.parse({
      version: PERSONAL_SYNC_STATE_VERSION,
    });
  }
}

/**
 * Persist sync state atomically.
 */
export async function savePersonalSyncState(
  vault: Vault,
  state: PersonalSyncState,
): Promise<void> {
  const parsed = PersonalSyncStateSchema.parse(state);
  await fs.mkdir(vault.auditDir, { recursive: true });
  const file = personalSyncStatePath(vault);
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
  await fs.rename(tmp, file);
}

/**
 * Append a sync queue item.
 */
export async function enqueueSyncAction(
  vault: Vault,
  item: Omit<SyncQueueItem, 'id' | 'enqueuedAt' | 'attempts'> & {
    id?: string;
    attempts?: number;
  },
): Promise<SyncQueueItem> {
  const entry = SyncQueueItemSchema.parse({
    id: item.id ?? `sq-${Date.now().toString(16)}`,
    action: item.action,
    enqueuedAt: new Date().toISOString(),
    attempts: item.attempts ?? 0,
    lastError: item.lastError,
    nextAttemptAt: item.nextAttemptAt,
  });
  await fs.mkdir(vault.auditDir, { recursive: true });
  await fs.appendFile(
    personalSyncQueuePath(vault),
    `${JSON.stringify(entry)}\n`,
    'utf8',
  );
  return entry;
}

/**
 * Read pending sync queue items.
 */
export async function loadSyncQueue(vault: Vault): Promise<SyncQueueItem[]> {
  try {
    const raw = await fs.readFile(personalSyncQueuePath(vault), 'utf8');
    const lines = raw.split('\n').filter((l) => l.trim());
    const out: SyncQueueItem[] = [];
    for (const line of lines) {
      const parsed = SyncQueueItemSchema.safeParse(JSON.parse(line));
      if (parsed.success) out.push(parsed.data);
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Replace sync queue contents.
 */
export async function saveSyncQueue(
  vault: Vault,
  items: SyncQueueItem[],
): Promise<void> {
  await fs.mkdir(vault.auditDir, { recursive: true });
  const file = personalSyncQueuePath(vault);
  const body = items.map((i) => JSON.stringify(SyncQueueItemSchema.parse(i))).join('\n');
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, body ? `${body}\n` : '', 'utf8');
  await fs.rename(tmp, file);
}
