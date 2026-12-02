import {
  loadFreshnessJudge,
  resolveFreshnessModelDir,
  type FreshnessJudge,
} from '@kmind/freshness-judge';
import type { Vault } from '../storage/vault.js';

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
  const dir = modelDir ?? resolveFreshnessModelDir(process.cwd()) ?? undefined;
  const judge = dir ? loadFreshnessJudge(dir) : null;
  return {
    filterStale,
    supersedeScore,
    dedupThreshold,
    modelConfidence,
    judge,
  };
}
