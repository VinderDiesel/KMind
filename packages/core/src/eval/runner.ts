import os from 'node:os';
import {
  EVAL_VERSION,
  EvalReportSchema,
  type ContextPack,
  type EvalAblation,
  type EvalCase,
  type EvalCaseResult,
  type EvalReport,
  type EvalSummary,
  type EvalSuite,
  type EvalView,
} from '@kmind/shared';
import type { SqliteStore } from '../storage/sqlite-store.js';
import { buildContextPack } from '../query/context-pack.js';
import { packSerializedChars } from '../query/pack-budget.js';
import { buildEvalSnapshot, makeEvalSnapshotRoot } from './snapshot.js';

const ALL_ABLATIONS: EvalAblation[] = [
  'full',
  'no_anchors',
  'no_semantics',
  'no_lessons',
];
const ALL_VIEWS: EvalView[] = ['frozen', 'current'];

/**
 * Run a task-level eval suite across ablation layers and time-split views.
 * Deterministic (no LLM / network / wall-clock ranking); always cleans up
 * temporary snapshot vaults.
 */
export async function runEvalSuite(options: {
  store: SqliteStore;
  suite: EvalSuite;
  ablations?: EvalAblation[];
  views?: EvalView[];
  now?: Date;
  workDir?: string;
}): Promise<EvalReport> {
  const ablations =
    options.ablations && options.ablations.length > 0
      ? options.ablations
      : ALL_ABLATIONS;
  const views =
    options.views && options.views.length > 0 ? options.views : ALL_VIEWS;
  const workDir = options.workDir ?? os.tmpdir();

  const resultsByKey = new Map<string, EvalCaseResult[]>();

  for (const ablation of ablations) {
    const targetRoot = await makeEvalSnapshotRoot(workDir, ablation);
    const snapshot = await buildEvalSnapshot(
      options.store,
      ablation,
      targetRoot,
    );
    try {
      const allAssets = await snapshot.store.queryAssets({ limit: 100_000 });
      const timestampById = new Map(
        allAssets.map((a) => [a.id, a.timestamp] as const),
      );
      for (const view of views) {
        const caseResults: EvalCaseResult[] = [];
        for (const evalCase of options.suite.cases) {
          caseResults.push(
            await runCase({
              store: snapshot.store,
              evalCase,
              ablation,
              view,
              timestampById,
            }),
          );
        }
        resultsByKey.set(resultKey(view, ablation), caseResults);
      }
    } finally {
      await snapshot.cleanup();
    }
  }

  const results: EvalCaseResult[] = [];
  const summaries: EvalSummary[] = [];
  for (const view of views) {
    for (const ablation of ablations) {
      const rows = resultsByKey.get(resultKey(view, ablation)) ?? [];
      results.push(...rows);
      summaries.push(summarize(view, ablation, rows));
    }
  }

  const report = EvalReportSchema.parse({
    version: EVAL_VERSION,
    suite: options.suite.name,
    generatedAt: (options.now ?? new Date()).toISOString(),
    summaries,
    results,
  });
  return report;
}

function resultKey(view: EvalView, ablation: EvalAblation): string {
  return `${view}|${ablation}`;
}

async function runCase(input: {
  store: SqliteStore;
  evalCase: EvalCase;
  ablation: EvalAblation;
  view: EvalView;
  timestampById: Map<string, string>;
}): Promise<EvalCaseResult> {
  const { store, evalCase, ablation, view, timestampById } = input;
  const startedAt = performance.now();
  const pack = await buildContextPack(store, {
    query: evalCase.query,
    ...(evalCase.project ? { project: evalCase.project } : {}),
    ...(evalCase.type ? { type: evalCase.type as never } : {}),
    ...(view === 'frozen' ? { asOf: evalCase.asOf } : {}),
    auditLog: false,
  });
  const latencyMs = Math.max(0, performance.now() - startedAt);

  const expectedFocus = new Set(evalCase.expectedFocusIds);
  const focusHit =
    pack.focus !== null && expectedFocus.has(pack.focus.id);
  const alternativesHit =
    focusHit ||
    pack.alternatives.some((a) => expectedFocus.has(a.id));
  const anchorHit =
    evalCase.expectedAnchors.length === 0
      ? true
      : evalCase.expectedAnchors.every((exp) =>
          pack.codeAnchors.some((c) => anchorMatches(exp, c)),
        );
  const empty = pack.focus === null;
  const hasGuidance = !empty || (pack.nextActions?.length ?? 0) > 0;
  const staleCitation =
    (pack.focus?.citesStale?.length ?? 0) > 0 ||
    pack.hints.some((h) => h.startsWith('cites_stale:'));
  const futureLeak =
    view === 'frozen'
      ? hasFutureLeak(pack, evalCase.asOf, timestampById)
      : false;

  return {
    caseId: evalCase.id,
    ablation,
    view,
    focusHit,
    alternativesHit,
    anchorHit,
    empty,
    hasGuidance,
    staleCitation,
    futureLeak,
    packChars: packSerializedChars(pack),
    latencyMs,
    focusId: pack.focus?.id ?? null,
    hints: pack.hints,
  };
}

/** Compare "file" or "file#symbol" expectation against a pack codeAnchor. */
export function anchorMatches(
  expected: string,
  actual: { file: string; symbol?: string },
): boolean {
  const hashIdx = expected.indexOf('#');
  const expectedFile = normalizeAnchorFile(
    hashIdx >= 0 ? expected.slice(0, hashIdx) : expected,
  );
  const expectedSymbol = hashIdx >= 0 ? expected.slice(hashIdx + 1) : '';
  if (normalizeAnchorFile(actual.file) !== expectedFile) return false;
  if (expectedSymbol) return actual.symbol === expectedSymbol;
  return true;
}

function normalizeAnchorFile(file: string): string {
  return file.trim().replace(/^\.\//, '');
}

function visibleIds(pack: ContextPack): string[] {
  const ids = new Set<string>();
  if (pack.focus) ids.add(pack.focus.id);
  for (const a of pack.alternatives) ids.add(a.id);
  for (const r of pack.related) ids.add(r.id);
  for (const n of pack.neighborhood?.nodes ?? []) ids.add(n.id);
  return [...ids];
}

function hasFutureLeak(
  pack: ContextPack,
  asOf: string,
  timestampById: Map<string, string>,
): boolean {
  const cutoff = Date.parse(asOf);
  if (!Number.isFinite(cutoff)) return false;
  for (const id of visibleIds(pack)) {
    const ts = timestampById.get(id);
    if (!ts) continue;
    const parsed = Date.parse(ts);
    if (Number.isFinite(parsed) && parsed > cutoff) return true;
  }
  return false;
}

function summarize(
  view: EvalView,
  ablation: EvalAblation,
  rows: EvalCaseResult[],
): EvalSummary {
  const total = rows.length;
  const rate = (pred: (r: EvalCaseResult) => boolean): number =>
    total === 0 ? 0 : rows.filter(pred).length / total;
  const avg = (pick: (r: EvalCaseResult) => number): number =>
    total === 0 ? 0 : rows.reduce((sum, r) => sum + pick(r), 0) / total;
  const round1 = (n: number): number => Math.round(n * 10) / 10;
  const emptyRows = rows.filter((r) => r.empty);
  const emptyWithGuidanceRate =
    emptyRows.length === 0
      ? 1
      : emptyRows.filter((r) => r.hasGuidance).length / emptyRows.length;
  return {
    ablation,
    view,
    cases: total,
    focusHitRate: rate((r) => r.focusHit),
    alternativesHitRate: rate((r) => r.alternativesHit),
    anchorHitRate: rate((r) => r.anchorHit),
    emptyRate: rate((r) => r.empty),
    emptyWithGuidanceRate,
    staleCitationRate: rate((r) => r.staleCitation),
    futureLeakCount: rows.filter((r) => r.futureLeak).length,
    avgPackChars: round1(avg((r) => r.packChars)),
    avgLatencyMs: round1(avg((r) => r.latencyMs)),
  };
}
