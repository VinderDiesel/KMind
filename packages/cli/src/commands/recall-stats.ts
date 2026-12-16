import { summarizeSearchQueryLogs } from '@kmind/core';
import type { RecallStatsReport } from '@kmind/shared';
import type { AppContext } from '../context.js';
import { success } from '../exit.js';

const DEFAULT_WINDOW_HOURS = 24;
const MAX_WINDOW_HOURS = 168;

/**
 * Clamp window hours to [1, 168].
 */
export function clampRecallWindowHours(raw: number | undefined): number {
  const n = Number.isFinite(raw) ? Math.floor(Number(raw)) : DEFAULT_WINDOW_HOURS;
  if (n < 1) return 1;
  if (n > MAX_WINDOW_HOURS) return MAX_WINDOW_HOURS;
  return n;
}

/**
 * Print or JSON-emit local recall stats from audit/search-queries.
 * `report=true` renders the P1-6 value report (with estimation caveats).
 */
export async function cmdRecallStats(
  ctx: AppContext,
  options: { project?: string; windowHours?: number; report?: boolean } = {},
): Promise<void> {
  const windowHours = clampRecallWindowHours(options.windowHours);
  const project = options.project?.trim() || undefined;
  const report = await summarizeSearchQueryLogs({
    auditDir: ctx.vault.auditDir,
    windowHours,
    project,
  });
  if (options.report && !ctx.json) {
    renderValueReport(report);
    return;
  }
  success(report, ctx.json);
}

/** Human-readable value report; estimates carry explicit caveats. */
function renderValueReport(report: RecallStatsReport): void {
  const lines: string[] = [];
  lines.push(`窗口 ${report.windowHours}h  状态 ${report.status}  查询 ${report.totals.queries}（pack ${report.totals.pack} / search ${report.totals.search}）`);
  lines.push(`空手率 ${pct(report.emptyRate)}  缓存命中 ${report.totals.cacheHits}`);
  if (report.appliedRate !== undefined) {
    lines.push(`召回落地率 ${pct(report.appliedRate)}（feedback ${report.feedbackCount} 条）`);
  }
  if (report.duplicateQueryRate !== undefined) {
    lines.push(
      `重复查询率 ${pct(report.duplicateQueryRate)} — 同窗口内 (project,kind,query) 重复，即会话去重可省的重复注入；估算节省 = 重复次数 × 平均 pack 字符（口径见 docs/EVAL.md，非对外硬数字）`,
    );
  }
  if (report.topEmptyQueries.length > 0) {
    lines.push('空手 Top 查询（知识缺口 → evolution 候选）：');
    for (const q of report.topEmptyQueries.slice(0, 5)) {
      lines.push(`  ×${q.count}  ${q.query}`);
    }
  }
  process.stdout.write(`${lines.join('\n')}\n`);
}

function pct(rate: number): string {
  return `${Math.round(rate * 1000) / 10}%`;
}
