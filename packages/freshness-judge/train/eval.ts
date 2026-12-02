import { hasConflictKeyword } from '../src/features.js';
import { createJudge, type FreshnessJudge } from '../src/infer.js';
import { loadFreshnessJudge } from '../src/load.js';
import { JUDGE_LABELS, type JudgeLabel, type JudgeWeights } from '../src/schema.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPairJsonl, type LabeledPair } from './dataset.js';

/** Per-class argmax counts on a held-out set. */
export interface ClassScore {
  label: JudgeLabel;
  total: number;
  correct: number;
}

/** Gate inputs shared by training and the eval command. */
export interface GateReport {
  accuracy: number;
  perClass: ClassScore[];
  keywordFreeSupersedes: { total: number; confident: number };
  sameProjectUnrelated: { total: number; falseSupersedes: number };
  passed: boolean;
}

/**
 * Score held-out pairs with the production judge wrapper.
 */
export function evaluateHeldout(weights: JudgeWeights, rows: LabeledPair[]): GateReport {
  return evaluateJudge(createJudge(weights), rows);
}

/**
 * Load artifact weights and score held-out rows. Missing weights return null.
 */
export function evaluateArtifact(dir: string, rows: LabeledPair[]): GateReport | null {
  const judge = loadFreshnessJudge(dir);
  if (!judge) return null;
  return evaluateJudge(judge, rows);
}

/**
 * Format a gate report as a few plain lines.
 */
export function formatReport(report: GateReport): string {
  const classes = report.perClass
    .map((item) => `${item.label} ${item.correct}/${item.total}`)
    .join(', ');
  return [
    `accuracy ${report.accuracy.toFixed(3)} (${classes})`,
    `keyword-free supersedes ${report.keywordFreeSupersedes.confident}/${report.keywordFreeSupersedes.total} >= 0.75`,
    `same-project unrelated false supersedes ${report.sameProjectUnrelated.falseSupersedes}/${report.sameProjectUnrelated.total}`,
    report.passed ? 'gate pass' : 'gate fail',
  ].join('\n');
}

function evaluateJudge(judge: FreshnessJudge, rows: LabeledPair[]): GateReport {
  const perClass = JUDGE_LABELS.map((label) => ({ label, total: 0, correct: 0 }));
  let correct = 0;
  let keywordTotal = 0;
  let keywordConfident = 0;
  let unrelatedTotal = 0;
  let falseSupersedes = 0;
  for (const row of rows) {
    const pred = judge.score(row.pair);
    const bucket = perClass.find((item) => item.label === row.label);
    if (bucket) {
      bucket.total += 1;
      if (pred.label === row.label) {
        bucket.correct += 1;
        correct += 1;
      }
    }
    const newText = `${row.pair.newTitle}\n${row.pair.newBody}`;
    if (row.label === 'supersedes' && !hasConflictKeyword(newText)) {
      keywordTotal += 1;
      if (pred.label === 'supersedes' && pred.confidence >= 0.75) keywordConfident += 1;
    }
    if (
      row.label === 'unrelated' &&
      row.pair.newProject.trim() === row.pair.candidateProject.trim()
    ) {
      unrelatedTotal += 1;
      if (pred.label === 'supersedes' && pred.confidence >= 0.75) falseSupersedes += 1;
    }
  }
  const accuracy = rows.length === 0 ? 0 : correct / rows.length;
  const passed =
    rows.length > 0 &&
    accuracy >= 0.85 &&
    keywordTotal > 0 &&
    keywordConfident === keywordTotal &&
    unrelatedTotal > 0 &&
    falseSupersedes === 0;
  return {
    accuracy,
    perClass,
    keywordFreeSupersedes: { total: keywordTotal, confident: keywordConfident },
    sameProjectUnrelated: { total: unrelatedTotal, falseSupersedes },
    passed,
  };
}

function main(): void {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const pkgRoot = path.resolve(here, '..', '..');
  let heldout = path.join(pkgRoot, 'train', 'seed', 'heldout.jsonl');
  let artifact = path.join(pkgRoot, 'artifact');
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const next = argv[i + 1];
    if (flag === '--heldout' && next) heldout = next;
    else if (flag === '--artifact' && next) artifact = next;
    else continue;
    i += 1;
  }
  const rows = loadPairJsonl(heldout);
  const report = evaluateArtifact(artifact, rows);
  if (!report) {
    console.error(`无法加载 ${artifact}`);
    process.exitCode = 1;
    return;
  }
  console.log(formatReport(report));
  if (!report.passed) process.exitCode = 1;
}

const entry = process.argv[1];
if (entry && path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url))) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : '评估失败');
    process.exitCode = 1;
  }
}
