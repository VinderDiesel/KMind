import os from 'node:os';
import {
  runIngest,
  type IngestPolicy,
  type IngestRunOptions,
} from '@kmind/core';
import type { IngestSource } from '@kmind/shared';
import type { AppContext } from '../context.js';
import { success } from '../exit.js';

export interface IngestCliOptions {
  dryRun?: boolean;
  policy?: string;
  /** Extra sources beyond config (tests / ad-hoc). */
  sources?: IngestSource[];
  /** Test hook: override home for `~` expansion. */
  homedir?: string;
}

/**
 * Run one ingest pass. Reads config.ingest.sources by default; `--sources`
 * overrides. `--policy` overrides config policy for this run.
 */
export async function cmdIngest(
  ctx: AppContext,
  options: IngestCliOptions = {},
): Promise<void> {
  const config = await ctx.vault.getConfig();
  const policy = (options.policy ??
    config.ingest.policy) as IngestPolicy;

  const runOptions: IngestRunOptions = {
    sources: options.sources ?? config.ingest.sources,
    policy,
    minMessages: config.ingest.minMessages,
    maxPerRun: config.ingest.maxPerRun,
    autoReview: config.ingest.autoReview,
    dryRun: options.dryRun,
    homedir: options.homedir ?? os.homedir(),
  };
  const report = await runIngest(ctx.vault, runOptions);
  success(
    {
      ran: report.ran,
      effectivePolicy: report.effectivePolicy,
      ...(report.degradedFromAuto
        ? {
            degradedFromAuto: true,
            degradeReason: report.degradeReason,
          }
        : {}),
      ingested: report.ingested,
      items: report.items,
      skipped: report.skipped,
      lastRunAt: report.lastRunAt,
      redactionsSummary: report.redactionsSummary,
      dryRun: Boolean(options.dryRun),
    },
    ctx.json,
  );
}
