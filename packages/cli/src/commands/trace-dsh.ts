import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  DshSessionTraceSchema,
  type DshSessionTrace,
} from '@kmind/shared';
import type { AppContext } from '../context.js';
import { success } from '../exit.js';

/** Platform directory under `raw/sessions/` holding dsh trace sidecars. */
export const DSH_TRACE_PLATFORM_DIR = 'deepseek-harness';

/** Tool names that count as raw code exploration churn. */
export const EXPLORE_TOOL_NAMES: ReadonlySet<string> = new Set([
  'read',
  'grep',
  'glob',
  'search',
  'bash',
  'list_dir',
  'find',
]);

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 1000;

/** Per-session analysis row rendered by `kmind trace dsh`. */
export interface DshTraceSessionRow {
  session: string;
  model?: string;
  turns: number;
  steps: number;
  kmindCallCount: number;
  kmindToolNames: string[];
  /** Step of the earliest kmind call, or null when the session used none. */
  firstKmindStep: number | null;
  exploreCallsBefore: number;
  exploreCallsAfter: number;
  injectedCount: number;
  injectedBytes: number;
  startedAt: string;
  endedAt: string;
}

/** Grouped averages comparing sessions that used kmind vs didn't. */
export interface DshTraceSummary {
  sessions: number;
  withKmind: number;
  withoutKmind: number;
  avgExploreCallsWithKmind?: number;
  avgExploreCallsWithoutKmind?: number;
  avgStepsWithKmind?: number;
  avgStepsWithoutKmind?: number;
  caveat: string;
}

export interface DshTraceReport {
  status: 'ok' | 'empty';
  traceDir: string;
  /** Valid traces loaded from disk (summary basis, may exceed `shown`). */
  total: number;
  /** Rows included in `sessions` after limit. */
  shown: number;
  /** Files matching the pattern that failed schema validation. */
  invalidFiles: number;
  limit: number;
  sessions: DshTraceSessionRow[];
  summary: DshTraceSummary;
}

/**
 * Clamp a user-supplied `--limit` to [1, 1000]; invalid input → default 20.
 */
export function clampTraceLimit(raw: number | undefined): number {
  const n = Number.isFinite(raw) ? Math.floor(Number(raw)) : DEFAULT_LIMIT;
  if (n < 1) return DEFAULT_LIMIT;
  return Math.min(n, MAX_LIMIT);
}

/**
 * Recursively load `*.trace.json` sidecars under `traceDir`. Files failing
 * `DshSessionTraceSchema` are counted as invalid and skipped.
 */
export async function loadDshTraces(
  traceDir: string,
): Promise<{ traces: Array<{ session: string; trace: DshSessionTrace }>; invalid: number }> {
  const files: string[] = [];
  await walkTraceDir(traceDir, files);
  const traces: Array<{ session: string; trace: DshSessionTrace }> = [];
  let invalid = 0;
  for (const file of files.sort()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await fs.readFile(file, 'utf8'));
    } catch {
      invalid += 1;
      continue;
    }
    const checked = DshSessionTraceSchema.safeParse(parsed);
    if (!checked.success) {
      invalid += 1;
      continue;
    }
    traces.push({
      session: path.basename(file).replace(/\.trace\.json$/, ''),
      trace: checked.data,
    });
  }
  return { traces, invalid };
}

async function walkTraceDir(dir: string, out: string[]): Promise<void> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await walkTraceDir(full, out);
    else if (e.isFile() && e.name.endsWith('.trace.json')) out.push(full);
  }
}

/**
 * Analyze one trace: kmind usage, first-kmind-step split of explore calls,
 * injected-context volume. Pure function over already-validated data.
 */
export function analyzeDshTrace(
  session: string,
  trace: DshSessionTrace,
): DshTraceSessionRow {
  const kmindSteps = trace.kmindCalls.map((c) => c.step);
  const firstKmindStep =
    kmindSteps.length > 0 ? Math.min(...kmindSteps) : null;
  const explore = trace.toolCalls.filter((c) =>
    EXPLORE_TOOL_NAMES.has(c.name.toLowerCase()),
  );
  const before =
    firstKmindStep === null
      ? 0
      : explore.filter((c) => c.step < firstKmindStep).length;
  const kmindToolNames = [...new Set(trace.kmindCalls.map((c) => c.name))];
  return {
    session,
    ...(trace.model ? { model: trace.model } : {}),
    turns: trace.turns,
    steps: trace.steps,
    kmindCallCount: trace.kmindCalls.length,
    kmindToolNames,
    firstKmindStep,
    exploreCallsBefore: before,
    exploreCallsAfter: explore.length - before,
    injectedCount: trace.injectedCount,
    injectedBytes: trace.injectedBytes,
    startedAt: trace.startedAt,
    endedAt: trace.endedAt,
  };
}

/**
 * Group rows by kmind usage and average explore calls / steps per group.
 * Averages are omitted for empty groups. Results are observational, not
 * causal — the caveat string says so.
 */
export function summarizeDshTraces(rows: DshTraceSessionRow[]): DshTraceSummary {
  const withKmind = rows.filter((r) => r.kmindCallCount > 0);
  const withoutKmind = rows.filter((r) => r.kmindCallCount === 0);
  const avg = (
    list: DshTraceSessionRow[],
    pick: (r: DshTraceSessionRow) => number,
  ): number | undefined =>
    list.length === 0
      ? undefined
      : Math.round((list.reduce((s, r) => s + pick(r), 0) / list.length) * 10) / 10;
  const exploreOf = (r: DshTraceSessionRow) =>
    r.exploreCallsBefore + r.exploreCallsAfter;
  return {
    sessions: rows.length,
    withKmind: withKmind.length,
    withoutKmind: withoutKmind.length,
    ...(avg(withKmind, exploreOf) !== undefined
      ? { avgExploreCallsWithKmind: avg(withKmind, exploreOf) }
      : {}),
    ...(avg(withoutKmind, exploreOf) !== undefined
      ? { avgExploreCallsWithoutKmind: avg(withoutKmind, exploreOf) }
      : {}),
    ...(avg(withKmind, (r) => r.steps) !== undefined
      ? { avgStepsWithKmind: avg(withKmind, (r) => r.steps) }
      : {}),
    ...(avg(withoutKmind, (r) => r.steps) !== undefined
      ? { avgStepsWithoutKmind: avg(withoutKmind, (r) => r.steps) }
      : {}),
    caveat:
      '观测数据，非因果结论：两组会话的任务类型/模型/用户行为不同，均值差异不能归因于 kmind。',
  };
}

/**
 * `kmind trace dsh` — analyze ingested dsh trace sidecars under
 * `raw/sessions/deepseek-harness/**\/*.trace.json`, newest first.
 * JSON mode emits `DshTraceReport`; human mode renders per-session lines
 * plus the with/without-kmind comparison.
 */
export async function cmdTraceDsh(
  ctx: AppContext,
  options: { limit?: number; json?: boolean } = {},
): Promise<void> {
  const json = options.json ?? ctx.json;
  const limit = clampTraceLimit(options.limit);
  const traceDir = path.join(
    ctx.vault.rawDir,
    'sessions',
    DSH_TRACE_PLATFORM_DIR,
  );
  const { traces, invalid } = await loadDshTraces(traceDir);

  if (traces.length === 0) {
    if (json) {
      success(
        {
          status: 'empty',
          traceDir,
          total: 0,
          shown: 0,
          invalidFiles: invalid,
          limit,
          sessions: [],
          summary: summarizeDshTraces([]),
        } satisfies DshTraceReport,
        json,
      );
      return;
    }
    process.stdout.write(
      `未在 ${traceDir} 找到 *.trace.json。` +
        (invalid > 0 ? `（${invalid} 个文件格式非法已跳过）` : '') +
        '先运行 `kmind ingest` 导入 deepseek-harness 会话。\n',
    );
    return;
  }

  const rows = traces
    .map(({ session, trace }) => analyzeDshTrace(session, trace))
    .sort((a, b) => b.endedAt.localeCompare(a.endedAt));
  const report: DshTraceReport = {
    status: 'ok',
    traceDir,
    total: rows.length,
    shown: Math.min(rows.length, limit),
    invalidFiles: invalid,
    limit,
    sessions: rows.slice(0, limit),
    // Summary covers every loaded trace, not just the displayed window.
    summary: summarizeDshTraces(rows),
  };
  if (json) {
    success(report, json);
    return;
  }
  process.stdout.write(`${renderDshTraceReport(report)}\n`);
}

/** Human-readable rendering of a DshTraceReport. */
function renderDshTraceReport(report: DshTraceReport): string {
  const lines: string[] = [];
  lines.push(
    `DSH trace @ ${report.traceDir} — 会话 ${report.total}（展示 ${report.shown}，limit ${report.limit}）` +
      (report.invalidFiles > 0 ? `，${report.invalidFiles} 个非法文件已跳过` : ''),
  );
  for (const r of report.sessions) {
    const kmind =
      r.kmindCallCount > 0
        ? `kmind ${r.kmindCallCount}（${r.kmindToolNames.join(', ')}）首步=${r.firstKmindStep}`
        : 'kmind 0';
    lines.push(
      `  ${r.session}  ${r.model ?? '?'}  turns=${r.turns} steps=${r.steps}  ` +
        `${kmind}  explore 前${r.exploreCallsBefore}/后${r.exploreCallsAfter}  ` +
        `injected ${r.injectedCount} 次/${r.injectedBytes}B`,
    );
  }
  const s = report.summary;
  lines.push('汇总：');
  lines.push(
    `  用 kmind：${s.withKmind} 会话` +
      (s.avgExploreCallsWithKmind !== undefined
        ? `，平均 explore ${s.avgExploreCallsWithKmind} 次，平均 steps ${s.avgStepsWithKmind}`
        : ''),
  );
  lines.push(
    `  未用 kmind：${s.withoutKmind} 会话` +
      (s.avgExploreCallsWithoutKmind !== undefined
        ? `，平均 explore ${s.avgExploreCallsWithoutKmind} 次，平均 steps ${s.avgStepsWithoutKmind}`
        : ''),
  );
  lines.push(`  ⚠ ${s.caveat}`);
  return lines.join('\n');
}
