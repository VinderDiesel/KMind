import {
  loadFreshnessJudge,
  resolveFreshnessModelDir,
  type FreshnessJudge,
} from '@kmind/freshness-judge';
import { statSync } from 'node:fs';
import path from 'node:path';
import type { Vault } from '../storage/vault.js';

const judgeCache = new Map<string, { mtimeMs: number; judge: FreshnessJudge | null }>();
const modelDirCache = new Map<string, string | null>();

/** Load the judge once per weights-file mtime (hot query path). */
function cachedJudge(dir: string): FreshnessJudge | null {
  let mtimeMs = -1;
  try {
    mtimeMs = statSync(path.join(dir, 'weights.json')).mtimeMs;
  } catch {
    mtimeMs = -1;
  }
  const hit = judgeCache.get(dir);
  if (hit && hit.mtimeMs === mtimeMs) return hit.judge;
  const judge = mtimeMs < 0 ? null : loadFreshnessJudge(dir);
  judgeCache.set(dir, { mtimeMs, judge });
  return judge;
}

function cachedModelDir(cwd: string): string | null {
  if (!modelDirCache.has(cwd)) modelDirCache.set(cwd, resolveFreshnessModelDir(cwd));
  return modelDirCache.get(cwd) ?? null;
}

/** Resolved freshness settings for one vault. */
export interface FreshnessRuntime {
  filterStale: boolean;
  supersedeScore: number;
  dedupThreshold: number;
  modelConfidence: number;
  judge: FreshnessJudge | null;
}

/**
 * Read freshness config and load weights when the artifact file exists.
 * A missing or invalid model leaves `judge` null.
 */
export async function loadFreshnessRuntime(vault: Vault): Promise<FreshnessRuntime> {
  let filterStale = true;
  let supersedeScore = 0.55;
  let dedupThreshold = 0.92;
  let modelConfidence = 0.75;
  let modelDir: string | undefined;
  try {
    const config = await vault.getConfig();
    filterStale = config.freshness.filterStale;
    supersedeScore = config.freshness.supersedeScore;
    modelConfidence = config.freshness.modelConfidence;
    dedupThreshold = config.capture.dedupThreshold;
    const configured = config.freshness.modelDir?.trim();
    if (configured) modelDir = configured;
  } catch {
    // Defaults keep search available when config cannot be read.
  }
  const dir = modelDir ?? cachedModelDir(process.cwd()) ?? undefined;
  const judge = dir ? cachedJudge(dir) : null;
  return {
    filterStale,
    supersedeScore,
    dedupThreshold,
    modelConfidence,
    judge,
  };
}
