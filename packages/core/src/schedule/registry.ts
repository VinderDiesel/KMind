import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import YAML from 'yaml';
import { z } from 'zod';
import { KMindError } from '@kmind/shared';
import { defaultPersonalVaultPath } from '../storage/resolve-vault.js';

export const SCHEDULE_JOB_IDS = [
  'organize',
  'experience_mine',
  'experience_digest',
  'ingest',
] as const;

export type ScheduleJobId = (typeof SCHEDULE_JOB_IDS)[number];

const ScheduleJobIdSchema = z.enum(SCHEDULE_JOB_IDS);

export const ScheduleRegistryEntrySchema = z.object({
  vault: z.string().min(1),
  jobs: z.array(ScheduleJobIdSchema).min(1),
});

export const ScheduleRegistrySchema = z.object({
  version: z.literal('1'),
  entries: z.array(ScheduleRegistryEntrySchema).default([]),
});

export type ScheduleRegistryEntry = z.infer<typeof ScheduleRegistryEntrySchema>;
export type ScheduleRegistry = z.infer<typeof ScheduleRegistrySchema>;

/**
 * Personal vault root (machine-local schedules + daemon pid live here).
 */
export function scheduleRegistryDir(
  options: { homedir?: string } = {},
): string {
  return defaultPersonalVaultPath({
    homedir: options.homedir ?? os.homedir(),
    env: process.env,
    platform: process.platform,
  });
}

/**
 * Absolute path to `schedules.yaml` under the personal vault root.
 */
export function scheduleRegistryPath(
  options: { homedir?: string } = {},
): string {
  return path.join(scheduleRegistryDir(options), 'schedules.yaml');
}

/**
 * PID file for the cross-vault `kmind daemon` process.
 */
export function daemonPidPath(options: { homedir?: string } = {}): string {
  return path.join(scheduleRegistryDir(options), 'daemon.pid');
}

/**
 * Log file for `kmind daemon start` (LaunchAgent / manual).
 */
export function daemonLogPath(options: { homedir?: string } = {}): string {
  return path.join(scheduleRegistryDir(options), 'daemon.log');
}

function normalizeVaultPath(vault: string): string {
  return path.resolve(vault.trim());
}

function assertNonEmptyJobs(jobs: ScheduleJobId[]): ScheduleJobId[] {
  const unique = [...new Set(jobs)];
  if (unique.length === 0) {
    throw new KMindError('At least one job is required', {
      category: 'CONFIG_ERROR',
      severity: 'high',
      retryable: true,
      suggestion: `Jobs: ${SCHEDULE_JOB_IDS.join(' | ')}`,
    });
  }
  return unique;
}

/**
 * Load registry from disk (empty default if missing).
 */
export async function loadScheduleRegistry(
  options: { homedir?: string } = {},
): Promise<ScheduleRegistry> {
  const file = scheduleRegistryPath(options);
  try {
    const raw = await fs.readFile(file, 'utf8');
    const parsed = YAML.parse(raw);
    return ScheduleRegistrySchema.parse(parsed);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { version: '1', entries: [] };
    }
    if (err instanceof z.ZodError) {
      throw new KMindError(`Invalid schedules registry: ${file}`, {
        category: 'CONFIG_ERROR',
        severity: 'high',
        retryable: false,
        suggestion: 'Fix YAML or remove the file and re-run `kmind schedule install`',
      });
    }
    throw err;
  }
}

/**
 * Persist registry YAML under the KMind home directory.
 */
export async function saveScheduleRegistry(
  registry: ScheduleRegistry,
  options: { homedir?: string } = {},
): Promise<string> {
  const parsed = ScheduleRegistrySchema.parse(registry);
  const dir = scheduleRegistryDir(options);
  await fs.mkdir(dir, { recursive: true });
  const file = scheduleRegistryPath(options);
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, YAML.stringify(parsed), 'utf8');
  await fs.rename(tmp, file);
  return file;
}

/**
 * Register or update a vault entry (dedupe vault path; merge jobs).
 */
export async function installScheduleEntry(
  vault: string,
  jobs: ScheduleJobId[],
  options: { homedir?: string } = {},
): Promise<{ registry: ScheduleRegistry; path: string; merged: boolean }> {
  const normalizedVault = normalizeVaultPath(vault);
  const nextJobs = assertNonEmptyJobs(jobs);
  const registry = await loadScheduleRegistry(options);
  const index = registry.entries.findIndex(
    (e) => normalizeVaultPath(e.vault) === normalizedVault,
  );
  let merged = false;
  if (index >= 0) {
    const prev = registry.entries[index]!;
    const combined = assertNonEmptyJobs([...prev.jobs, ...nextJobs]);
    merged =
      combined.length !== prev.jobs.length ||
      combined.some((j, i) => j !== prev.jobs[i]);
    registry.entries[index] = { vault: normalizedVault, jobs: combined };
  } else {
    registry.entries.push({ vault: normalizedVault, jobs: nextJobs });
  }
  const saved = await saveScheduleRegistry(registry, options);
  return { registry, path: saved, merged };
}

/**
 * Remove jobs from a vault entry (drop entry when no jobs remain).
 */
export async function uninstallScheduleEntry(
  vault: string,
  jobs?: ScheduleJobId[],
  options: { homedir?: string } = {},
): Promise<{
  registry: ScheduleRegistry;
  path: string;
  removed: boolean;
}> {
  const normalizedVault = normalizeVaultPath(vault);
  const registry = await loadScheduleRegistry(options);
  const index = registry.entries.findIndex(
    (e) => normalizeVaultPath(e.vault) === normalizedVault,
  );
  if (index < 0) {
    return {
      registry,
      path: scheduleRegistryPath(options),
      removed: false,
    };
  }

  if (!jobs || jobs.length === 0) {
    registry.entries.splice(index, 1);
  } else {
    const want = new Set(jobs);
    const entry = registry.entries[index]!;
    const remaining = entry.jobs.filter((j) => !want.has(j));
    if (remaining.length === 0) {
      registry.entries.splice(index, 1);
    } else {
      registry.entries[index] = {
        vault: normalizedVault,
        jobs: remaining,
      };
    }
  }

  const saved = await saveScheduleRegistry(registry, options);
  return { registry, path: saved, removed: true };
}

/**
 * List registered vault schedules (in-memory snapshot).
 */
export async function listScheduleRegistry(
  options: { homedir?: string } = {},
): Promise<ScheduleRegistry> {
  return loadScheduleRegistry(options);
}