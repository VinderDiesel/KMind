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
import type { Embedder } from '../embedding/types.js';
import { defaultEmbedder } from '../embedding/resolve.js';
import { buildEvalSnapshot, makeEvalSnapshotRoot } from './snapshot.js';

/** Default layers (kept stable for existing reports); channel ablations are opt-in. */
const ALL_ABLATIONS: EvalAblation[] = [
  'full',
  'no_anchors',
  'no_semantics',
  'no_lessons',
];

/** Every supported ablation, including retrieval-channel drops. */
export const EVAL_ABLATIONS: readonly EvalAblation[] = [
  ...ALL_ABLATIONS,
  'no_vectors',
  'no_graph',
  'no_entities',
];
const RANK_CUTOFF = 5;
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
  /** Dense model for snapshot vectors + queries (offline n-gram default). */
  embedder?: Embedder;
  /** Channel-weight override (ranker training). */
  weights?: Partial<import('../query/retrieve.js').ChannelWeights>;
}): Promise<EvalReport> {
  const embedder = options.embedder ?? defaultEmbedder();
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
      { embedder },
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
              embedder: ablation === 'no_vectors' ? null : embedder,
              weights: options.weights,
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
  embedder: Embedder | null;
  weights?: Partial<import('../query/retrieve.js').ChannelWeights>;
}): Promise<EvalCaseResult> {
  const { store, evalCase, ablation, view, timestampById } = input;
  const startedAt = performance.now();
  const pack = await buildContextPack(store, {
    query: evalCase.query,
    ...(evalCase.project ? { project: evalCase.project } : {}),
    ...(evalCase.type ? { type: evalCase.type as never } : {}),
    ...(view === 'frozen' ? { asOf: evalCase.asOf } : {}),
    auditLog: false,
    embedder: input.embedder,
    ...(input.weights ? { weights: input.weights } : {}),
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
    ...rankingMetrics(pack, evalCase),
  };
}

/** Pack ranking as the Agent sees it: focus, then alternatives, then facet items. */
export function packRanking(pack: ContextPack): string[] {
  const ids: string[] = [];
  const push = (id: string) => {
    if (!ids.includes(id)) ids.push(id);
  };
  if (pack.focus) push(pack.focus.id);
  for (const a of pack.alternatives) push(a.id);
  for (const f of pack.facets ?? []) for (const item of f.items) push(item.id);
  return ids;
}

function packTypes(pack: ContextPack): Set<string> {
  const types = new Set<string>();
  if (pack.focus) types.add(pack.focus.type);
  for (const a of pack.alternatives) types.add(a.type);
  for (const f of pack.facets ?? []) {
    if (f.items.length > 0) types.add(f.type);
  }
  return types;
}

/**
 * recall@5 / reciprocal rank / binary nDCG@5 against expectedFocusIds ∪
 * relevantIds, plus facet coverage against expectedFacets.
 */
export function rankingMetrics(
  pack: ContextPack,
  evalCase: Pick<EvalCase, 'expectedFocusIds' | 'relevantIds' | 'expectedFacets'>,
): Pick<
  EvalCaseResult,
  'firstRelevantRank' | 'recallAt5' | 'reciprocalRank' | 'ndcgAt5' | 'facetCoverage' | 'ranked'
> {
  const expectedFacets = evalCase.expectedFacets ?? [];
  const types = packTypes(pack);
  const facetCoverage =
    expectedFacets.length === 0
      ? 1
      : expectedFacets.filter((t) => types.has(t)).length / expectedFacets.length;
  const relevant = new Set([...evalCase.expectedFocusIds, ...(evalCase.relevantIds ?? [])]);
  if (relevant.size === 0) {
    return {
      firstRelevantRank: null,
      recallAt5: 0,
      reciprocalRank: 0,
      ndcgAt5: 0,
      facetCoverage,
      ranked: false,
    };
  }
  const ranking = packRanking(pack);
  const firstIdx = ranking.findIndex((id) => relevant.has(id));
  const top = ranking.slice(0, RANK_CUTOFF);
  const hitsTop = top.filter((id) => relevant.has(id)).length;
  let dcg = 0;
  top.forEach((id, i) => {
    if (relevant.has(id)) dcg += 1 / Math.log2(i + 2);
  });
  let idcg = 0;
  for (let i = 0; i < Math.min(relevant.size, RANK_CUTOFF); i++) idcg += 1 / Math.log2(i + 2);
  return {
    firstRelevantRank: firstIdx >= 0 ? firstIdx + 1 : null,
    recallAt5: hitsTop / Math.min(relevant.size, RANK_CUTOFF),
    reciprocalRank: firstIdx >= 0 ? 1 / (firstIdx + 1) : 0,
    ndcgAt5: idcg === 0 ? 0 : dcg / idcg,
    facetCoverage,
    ranked: true,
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
    ...rankedSummary(rows),
  };
}

function rankedSummary(rows: EvalCaseResult[]): Pick<
  EvalSummary,
  'recallAt5' | 'mrr' | 'ndcgAt5' | 'facetCoverage' | 'rankedCases' | 'p95LatencyMs'
> {
  const ranked = rows.filter((r) => r.ranked);
  const mean = (pick: (r: EvalCaseResult) => number, from: EvalCaseResult[]): number =>
    from.length === 0 ? 0 : from.reduce((s, r) => s + pick(r), 0) / from.length;
  const round3 = (n: number): number => Math.round(n * 1000) / 1000;
  const latencies = rows.map((r) => r.latencyMs).sort((a, b) => a - b);
  const p95 =
    latencies.length === 0
      ? 0
      : latencies[Math.min(latencies.length - 1, Math.ceil(latencies.length * 0.95) - 1)]!;
  return {
    recallAt5: round3(mean((r) => r.recallAt5, ranked)),
    mrr: round3(mean((r) => r.reciprocalRank, ranked)),
    ndcgAt5: round3(mean((r) => r.ndcgAt5, ranked)),
    facetCoverage: rows.length === 0 ? 1 : round3(mean((r) => r.facetCoverage, rows)),
    rankedCases: ranked.length,
    p95LatencyMs: Math.round(p95 * 10) / 10,
  };
}
