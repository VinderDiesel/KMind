import { readFileSync } from 'node:fs';
import path from 'node:path';
import { EvalSuiteSchema } from '@kmind/shared';
import {
  defaultChannelWeights,
  mineSynonyms,
  runEvalSuite,
  saveRankerIfImproved,
  saveSynonyms,
  trainChannelWeights,
  type ChannelWeights,
} from '@kmind/core';
import type { AppContext } from '../context.js';
import { success } from '../exit.js';

async function heldOutMrr(
  ctx: AppContext,
  suitePath: string,
  weights: ChannelWeights,
  holdout: boolean,
): Promise<number> {
  const suite = EvalSuiteSchema.parse(JSON.parse(readFileSync(suitePath, 'utf8')));
  const cases = suite.cases.filter((_, i) => (holdout ? i % 3 === 0 : i % 3 !== 0));
  if (cases.length === 0) return 0;
  const report = await runEvalSuite({
    store: ctx.store,
    suite: { ...suite, cases },
    ablations: ['full'],
    views: ['current'],
    weights,
  });
  return report.summaries[0]?.mrr ?? 0;
}

/**
 * Train channel weights on 2/3 of a suite and keep them only when the
 * held-out third does not lose MRR.
 */
export async function cmdRankerTrain(
  ctx: AppContext,
  suitePath: string,
): Promise<void> {
  const baseline = defaultChannelWeights(null);
  const baselineHeld = await heldOutMrr(ctx, suitePath, baseline, true);
  const trained = await trainChannelWeights(baseline, (w) =>
    heldOutMrr(ctx, suitePath, w, false),
  );
  const heldOutMrrValue = await heldOutMrr(ctx, suitePath, trained.weights, true);
  const saved = await saveRankerIfImproved(ctx.vault.root, {
    version: '1',
    weights: trained.weights,
    trainedAt: new Date().toISOString(),
    heldOutMrr: heldOutMrrValue,
    baselineMrr: baselineHeld,
  });
  success(
    { saved, weights: trained.weights, baselineMrr: baselineHeld, heldOutMrr: heldOutMrrValue },
    ctx.json,
  );
}

/** Mine query-log synonyms into vault synonyms.json. */
export async function cmdRankerSynonyms(ctx: AppContext): Promise<void> {
  const dir = path.join(ctx.vault.auditDir, 'search-queries');
  const { readdir, readFile } = await import('node:fs/promises');
  let names: string[] = [];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith('.jsonl'));
  } catch {
    names = [];
  }
  const rows: Array<{ query: string; topId: string | null }> = [];
  for (const name of names) {
    const text = await readFile(path.join(dir, name), 'utf8');
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line) as {
          query?: string;
          focusId?: string | null;
          topHits?: Array<{ id: string }>;
        };
        rows.push({
          query: row.query ?? '',
          topId: row.focusId ?? row.topHits?.[0]?.id ?? null,
        });
      } catch {
        /* skip corrupt line */
      }
    }
  }
  const map = mineSynonyms(rows);
  await saveSynonyms(ctx.vault.root, map);
  success({ terms: Object.keys(map).length }, ctx.json);
}
