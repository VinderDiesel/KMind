import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JUDGE_LABELS, ManifestSchema, type JudgeWeights } from '../src/schema.js';
import { loadAuditSupersedes, loadPairJsonl, type LabeledPair } from './dataset.js';
import { evaluateHeldout, formatReport } from './eval.js';
import { adamStep, batchGrad, initAdam, initMlp, mulberry32, toJudgeWeights } from './mlp.js';

/** Knobs for one from-scratch run. */
export interface TrainOptions {
  trainRows: LabeledPair[];
  heldoutRows: LabeledPair[];
  hiddenDim?: number;
  epochs?: number;
  lr?: number;
  gradClip?: number;
  seed?: number;
  outDir?: string;
  log?: (line: string) => void;
}

/** Result of training. Weights are present even when the gate fails. */
export interface TrainResult {
  weights: JudgeWeights;
  losses: number[];
  report: ReturnType<typeof evaluateHeldout>;
  wrote: boolean;
}

/**
 * Train from random initialization and write weights only when the held-out gate passes.
 */
export function trainFromScratch(options: TrainOptions): TrainResult {
  const hiddenDim = options.hiddenDim ?? 16;
  const epochs = options.epochs ?? 400;
  const lr = options.lr ?? 0.05;
  const gradClip = options.gradClip ?? 1;
  const seed = options.seed ?? 20261202;
  const params = initMlp(hiddenDim, mulberry32(seed));
  const state = initAdam(params);
  const batch = options.trainRows.map((row) => ({
    x: row.features,
    y: JUDGE_LABELS.indexOf(row.label),
  }));
  const losses: number[] = [];
  for (let epoch = 1; epoch <= epochs; epoch++) {
    const { loss, grad } = batchGrad(params, batch);
    adamStep(params, grad, state, lr, gradClip);
    losses.push(loss);
    options.log?.(`epoch ${epoch} loss ${loss.toFixed(4)}`);
  }
  const weights = toJudgeWeights(params);
  const report = evaluateHeldout(weights, options.heldoutRows);
  const wrote = report.passed && options.outDir ? writeArtifact(options.outDir, weights) : false;
  return { weights, losses, report, wrote };
}

/**
 * Write `weights.json` and `manifest.json` via a temp file rename.
 * @returns true when both files are in `dir`
 */
export function writeArtifact(dir: string, weights: JudgeWeights): boolean {
  mkdirSync(dir, { recursive: true });
  const manifest = ManifestSchema.parse({
    version: 1,
    inputDim: weights.inputDim,
    hiddenDim: weights.hiddenDim,
    labels: [...JUDGE_LABELS],
    featureVersion: 1,
  });
  writeAtomic(path.join(dir, 'weights.json'), `${JSON.stringify(weights)}\n`);
  writeAtomic(path.join(dir, 'manifest.json'), `${JSON.stringify(manifest)}\n`);
  return true;
}

function writeAtomic(file: string, contents: string): void {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, contents, 'utf8');
  renameSync(tmp, file);
}

function parseArgs(argv: string[]): {
  train: string;
  heldout: string;
  out: string;
  hidden: number;
  epochs: number;
  lr: number;
  clip: number;
  seed: number;
  audit?: string;
  knowledge?: string;
} {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const pkgRoot = path.resolve(here, '..', '..');
  const args = {
    train: path.join(pkgRoot, 'train', 'seed', 'train.jsonl'),
    heldout: path.join(pkgRoot, 'train', 'seed', 'heldout.jsonl'),
    out: path.join(pkgRoot, 'artifact'),
    hidden: 16,
    epochs: 400,
    lr: 0.05,
    clip: 1,
    seed: 20261202,
    audit: undefined as string | undefined,
    knowledge: undefined as string | undefined,
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const next = argv[i + 1];
    if (flag === '--train' && next) args.train = next;
    else if (flag === '--heldout' && next) args.heldout = next;
    else if (flag === '--out' && next) args.out = next;
    else if (flag === '--hidden' && next) args.hidden = Number(next);
    else if (flag === '--epochs' && next) args.epochs = Number(next);
    else if (flag === '--lr' && next) args.lr = Number(next);
    else if (flag === '--clip' && next) args.clip = Number(next);
    else if (flag === '--seed' && next) args.seed = Number(next);
    else if (flag === '--audit' && next) args.audit = next;
    else if (flag === '--knowledge' && next) args.knowledge = next;
    else continue;
    i += 1;
  }
  return args;
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  if ((args.audit && !args.knowledge) || (!args.audit && args.knowledge)) {
    console.error('--audit 与 --knowledge 必须同时提供');
    process.exitCode = 1;
    return;
  }
  const trainRows = loadPairJsonl(args.train);
  const heldoutRows = loadPairJsonl(args.heldout);
  if (args.audit && args.knowledge) {
    trainRows.push(...loadAuditSupersedes(args.audit, args.knowledge));
  }
  const result = trainFromScratch({
    trainRows,
    heldoutRows,
    hiddenDim: args.hidden,
    epochs: args.epochs,
    lr: args.lr,
    gradClip: args.clip,
    seed: args.seed,
    outDir: args.out,
    log: (line) => console.log(line),
  });
  console.log(formatReport(result.report));
  if (!result.report.passed) {
    console.error('门槛未通过，未写入权重');
    process.exitCode = 1;
    return;
  }
  console.log(`wrote ${args.out}`);
}

const entry = process.argv[1];
if (entry && path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url))) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : '训练失败');
    process.exitCode = 1;
  }
}
