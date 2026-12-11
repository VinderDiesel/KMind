import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  EXPERIENCE_MINE_CURSOR_VERSION,
  ExperienceMineCursorSchema,
  type ExperienceMineCursor,
} from '@kmind/shared';
import type { Vault } from '../storage/vault.js';

/**
 * Path for experience mine cursor under audit/ (not committed).
 */
export function experienceMineCursorPath(vault: Vault): string {
  return path.join(vault.auditDir, 'experience-mine-cursor.json');
}

/**
 * Load mine cursor (empty default).
 */
export async function loadExperienceMineCursor(
  vault: Vault,
): Promise<ExperienceMineCursor> {
  try {
    const raw = await fs.readFile(experienceMineCursorPath(vault), 'utf8');
    return ExperienceMineCursorSchema.parse(JSON.parse(raw));
  } catch {
    return ExperienceMineCursorSchema.parse({
      version: EXPERIENCE_MINE_CURSOR_VERSION,
      repos: {},
    });
  }
}

/**
 * Persist mine cursor atomically.
 */
export async function saveExperienceMineCursor(
  vault: Vault,
  cursor: ExperienceMineCursor,
): Promise<void> {
  const parsed = ExperienceMineCursorSchema.parse(cursor);
  await fs.mkdir(vault.auditDir, { recursive: true });
  const file = experienceMineCursorPath(vault);
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
  await fs.rename(tmp, file);
}

/**
 * Lookback ISO date for first mine of a repo (UTC midnight - lookbackDays).
 */
export function lookbackSinceIso(lookbackDays: number, now = new Date()): string {
  const d = new Date(now.getTime() - lookbackDays * 24 * 60 * 60 * 1000);
  return d.toISOString();
}
