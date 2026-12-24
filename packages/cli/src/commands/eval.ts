import { promises as fs } from 'node:fs';
import {
  EvalAblationEnum,
  EvalSuiteSchema,
  EvalViewEnum,
  ExitCode,
  KMindError,
  type EvalReport,
  type EvalSuite,
} from '@kmind/shared';
import { runContentEval, runEvalSuite } from '@kmind/core';
import type { AppContext } from '../context.js';
import { fail, success } from '../exit.js';

/**
 * Score FEATURE_TREE acceptance questions and content contracts.
 */
export async function cmdEvalContent(
  ctx: AppContext,
  options: { project: string },
): Promise<void> {
  const project = options.project.trim();
  if (!project || project === 'global') {
    fail(
      new KMindError('eval content: 必须传明确 --project', {
        category: 'CONFIG_ERROR',
        severity: 'medium',
        retryable: true,
        suggestion: 'kmind eval content --project kmind',
      }),
      ctx.json,
    );
  }
  const report = await runContentEval({
    store: ctx.store,
    vaultRoot: ctx.vault.root,
    project,
  });
  if (ctx.json) {
    success(report, true);
  } else {
    process.stdout.write(
      `content eval project=${report.project} answerRate=${report.answerRate} contractPassRate=${report.contractPassRate} caseClosedRate=${report.caseClosedRate} pass=${report.pass}\n`,
    );
    for (const f of report.failures) process.stdout.write(`- ${f}\n`);
  }
  if (!report.pass) {
    process.exitCode = ExitCode.GENERAL;
  }
}

/**
 * Run a task-level eval suite (time-split views + ablation layers).
 */
export async function cmdEvalRun(
  ctx: AppContext,
  options: { suite?: string; ablations?: string; views?: string },
): Promise<void> {
  const suitePath = options.suite?.trim();
  if (!suitePath) {
    fail(
      new KMindError('--suite <file> is required', {
        category: 'CONFIG_ERROR',
        severity: 'medium',
        retryable: true,
        suggestion: 'kmind eval run --suite tests/eval/fixtures/basic.suite.json',
      }),
      ctx.json,
    );
  }

  let raw: string;
  try {
    raw = await fs.readFile(suitePath!, 'utf8');
  } catch (err) {
    fail(
      new KMindError(
        `Cannot read eval suite: ${suitePath} (${err instanceof Error ? err.message : String(err)})`,
        {
          category: 'CONFIG_ERROR',
          severity: 'medium',
          retryable: true,
          suggestion: 'Pass an existing JSON suite file path',
        },
      ),
      ctx.json,
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw!);
  } catch (err) {
    fail(
      new KMindError(
        `Invalid JSON in eval suite: ${err instanceof Error ? err.message : String(err)}`,
        {
          category: 'CONFIG_ERROR',
          severity: 'medium',
          retryable: true,
          suggestion: 'Fix JSON syntax in the suite file',
        },
      ),
      ctx.json,
    );
  }

  const suiteParse = EvalSuiteSchema.safeParse(parsedJson);
  if (!suiteParse.success) {
    const issues = suiteParse.error.issues
      .map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`)
      .join('; ');
    fail(
      new KMindError(`Invalid eval suite: ${issues}`, {
        category: 'CONFIG_ERROR',
        severity: 'medium',
        retryable: true,
        suggestion:
          'Suite must match EvalSuiteSchema (version "1", name, cases[] with id/query/asOf/expectedFocusIds)',
      }),
      ctx.json,
    );
  }

  const ablations = parseEnumList(
    options.ablations,
    EvalAblationEnum,
    'ablations',
  );
  const views = parseEnumList(options.views, EvalViewEnum, 'views');

  const report = await runEvalSuite({
    store: ctx.store,
    suite: suiteParse.data,
    ...(ablations ? { ablations } : {}),
    ...(views ? { views } : {}),
  });

  const gate = evaluateGate(suiteParse.data.thresholds, report.summaries);

  if (ctx.json) {
    success({ ...report, gate }, true);
    if (!gate.pass) process.exit(ExitCode.GENERAL);
    return;
  }

  process.stdout.write(
    'view | ablation | cases | focusHit | altHit | anchorHit | empty | guided | stale | leak | avgChars | avgMs | recall@5 | mrr | ndcg@5 | facet | p95Ms\n',
  );
  for (const s of report.summaries) {
    process.stdout.write(
      [
        s.view,
        s.ablation,
        String(s.cases),
        pct(s.focusHitRate),
        pct(s.alternativesHitRate),
        pct(s.anchorHitRate),
        pct(s.emptyRate),
        pct(s.emptyWithGuidanceRate),
        pct(s.staleCitationRate),
        String(s.futureLeakCount),
        String(s.avgPackChars),
        String(s.avgLatencyMs),
        pct(s.recallAt5),
        pct(s.mrr),
        pct(s.ndcgAt5),
        pct(s.facetCoverage),
        String(s.p95LatencyMs),
      ].join(' | ') + '\n',
    );
  }
  if (!suiteParse.data.thresholds) return;
  if (gate.pass) {
    process.stdout.write('GATE_PASS (current|full)\n');
  } else {
    for (const f of gate.failures) {
      process.stdout.write(`GATE_FAIL ${f}\n`);
    }
    process.exit(ExitCode.GENERAL);
  }
}

interface GateResult {
  pass: boolean;
  failures: string[];
}

/** Threshold regression gate on the canonical `current|full` summary. */
function evaluateGate(
  thresholds: EvalSuite['thresholds'],
  summaries: EvalReport['summaries'],
): GateResult {
  if (!thresholds) return { pass: true, failures: [] };
  const s = summaries.find(
    (x) => x.view === 'current' && x.ablation === 'full',
  );
  if (!s) return { pass: true, failures: [] };
  const failures: string[] = [];
  if (
    thresholds.focusHitRate !== undefined &&
    s.focusHitRate < thresholds.focusHitRate
  ) {
    failures.push(
      `focusHitRate ${s.focusHitRate} < ${thresholds.focusHitRate}`,
    );
  }
  if (
    thresholds.maxAvgPackChars !== undefined &&
    s.avgPackChars > thresholds.maxAvgPackChars
  ) {
    failures.push(
      `avgPackChars ${s.avgPackChars} > ${thresholds.maxAvgPackChars}`,
    );
  }
  if (
    thresholds.emptyWithGuidanceRate !== undefined &&
    s.emptyWithGuidanceRate < thresholds.emptyWithGuidanceRate
  ) {
    failures.push(
      `emptyWithGuidanceRate ${s.emptyWithGuidanceRate} < ${thresholds.emptyWithGuidanceRate}`,
    );
  }
  const floors = ['recallAt5', 'mrr', 'ndcgAt5', 'facetCoverage'] as const;
  for (const key of floors) {
    const min = thresholds[key];
    if (min !== undefined && s[key] < min) {
      failures.push(`${key} ${s[key]} < ${min}`);
    }
  }
  return { pass: failures.length === 0, failures };
}

function pct(rate: number): string {
  return `${Math.round(rate * 1000) / 10}%`;
}

function parseEnumList<T extends string>(
  raw: string | undefined,
  schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false } } & {
    options: readonly T[];
  },
  flag: string,
): T[] | undefined {
  if (!raw?.trim()) return undefined;
  const values = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (values.length === 0) return undefined;
  const out: T[] = [];
  for (const v of values) {
    const parsed = schema.safeParse(v);
    if (!parsed.success) {
      throw new KMindError(`invalid --${flag} value: ${v}`, {
        category: 'CONFIG_ERROR',
        severity: 'medium',
        retryable: true,
        suggestion: `Use comma-separated values from: ${schema.options.join('|')}`,
      });
    }
    if (!out.includes(parsed.data)) out.push(parsed.data);
  }
  return out;
}
