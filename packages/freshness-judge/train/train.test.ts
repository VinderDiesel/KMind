import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { forward } from '../src/infer.js';
import { hasConflictKeyword, titleSimilarity, type PairText } from '../src/features.js';
import { loadAuditSupersedes, loadPairJsonl, type LabeledPair } from './dataset.js';
import { forwardProbs, initMlp, mulberry32, toJudgeWeights } from './mlp.js';
import { trainFromScratch } from './train.js';

describe('freshness judge train', () => {
  it('given random weights when both forwards run then probabilities match', () => {
    const params = initMlp(8, mulberry32(7));
    const input = [0.1, 0.2, 0.3, 0.4, 0.5, 1, 0, 0.2, 0.8];
    const local = forwardProbs(params, input);
    const shared = forward(toJudgeWeights(params), input);
    expect(local).toHaveLength(3);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs((local[i] ?? 0) - (shared[i] ?? 0))).toBeLessThan(1e-6);
    }
  });

  it('given separable features when one short run finishes then loss drops and weights parse', () => {
    const rows = separableRows();
    const result = trainFromScratch({
      trainRows: rows,
      heldoutRows: rows,
      epochs: 25,
      lr: 0.08,
      seed: 3,
    });
    const first = result.losses[0] ?? 1;
    const last = result.losses.at(-1) ?? 1;
    expect(last).toBeLessThan(first);
    expect(result.weights.inputDim).toBe(9);
    expect(result.weights.w1).toHaveLength(16 * 9);
    expect(result.wrote).toBe(false);
  });

  it('given heldout without a keyword-free supersede when training finishes then no artifact is written', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'kmind-judge-train-'));
    try {
      const row = pairRow('unrelated', 'northwind', 'northwind');
      const result = trainFromScratch({
        trainRows: [row],
        heldoutRows: [row],
        epochs: 2,
        outDir: dir,
      });
      expect(result.report.passed).toBe(false);
      expect(result.wrote).toBe(false);
      expect(existsSync(path.join(dir, 'weights.json'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('given seed jsonl when loaded then the three required slices exist', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'seed');
    for (const name of ['train.jsonl', 'heldout.jsonl']) {
      const rows = loadPairJsonl(path.join(root, name));
      expect(new Set(rows.map((row) => row.label)).size).toBe(3);
      const duplicates = rows.filter((row) => row.label === 'duplicate');
      expect(duplicates.length).toBeGreaterThan(0);
      for (const row of duplicates) {
        expect(titleSimilarity(row.pair.newTitle, row.pair.candidateTitle)).toBeLessThan(0.92);
      }
      const free = rows.filter(
        (row) =>
          row.label === 'supersedes' &&
          !hasConflictKeyword(`${row.pair.newTitle}\n${row.pair.newBody}`),
      );
      expect(free.length).toBeGreaterThan(0);
      const sameProject = rows.filter(
        (row) =>
          row.label === 'unrelated' &&
          row.pair.newProject === row.pair.candidateProject,
      );
      expect(sameProject.length).toBeGreaterThan(0);
    }
  });

  it('given an outcome jsonl and two cards when audit is loaded then only supersede pairs return', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'kmind-judge-audit-'));
    try {
      const knowledge = path.join(dir, 'knowledge');
      mkdirSync(knowledge);
      writeFileSync(
        path.join(knowledge, 'old.md'),
        card('k-2026-01-01-001', 'old title', 'northwind', '2026-01-01T00:00:00.000Z'),
      );
      writeFileSync(
        path.join(knowledge, 'new.md'),
        card('k-2026-06-01-001', 'new title', 'northwind', '2026-06-01T00:00:00.000Z'),
      );
      const audit = path.join(dir, 'audit');
      mkdirSync(audit);
      writeFileSync(
        path.join(audit, 'day.jsonl'),
        [
          JSON.stringify({
            kind: 'suggestion',
            action: 'supersede',
            candidateId: 'k-2026-01-01-001',
            replacementId: 'k-2026-06-01-001',
          }),
          JSON.stringify({
            kind: 'outcome',
            action: 'deprecate',
            candidateId: 'k-2026-01-01-001',
          }),
          JSON.stringify({
            kind: 'outcome',
            action: 'supersede',
            candidateId: 'k-2026-01-01-001',
            replacementId: 'k-2026-06-01-001',
          }),
        ].join('\n'),
      );
      const rows = loadAuditSupersedes(audit, knowledge);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.label).toBe('supersedes');
      expect(rows[0]?.pair.newTitle).toBe('new title');
      expect(rows[0]?.pair.candidateTitle).toBe('old title');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function separableRows(): LabeledPair[] {
  const specs: Array<[number[], LabeledPair['label']]> = [
    [[1, 0, 0, 0, 0, 0, 0, 0, 0], 'unrelated'],
    [[0, 1, 0, 0, 0, 0, 0, 0, 0], 'duplicate'],
    [[0, 0, 1, 0, 0, 0, 0, 0, 0], 'supersedes'],
  ];
  return specs.map(([features, label]) => ({
    label,
    features,
    pair: dummyPair(),
  }));
}

function pairRow(label: LabeledPair['label'], project: string, candidateProject: string): LabeledPair {
  const pair = dummyPair();
  pair.newProject = project;
  pair.candidateProject = candidateProject;
  return { label, pair, features: [0, 0, 0, 0, 0, 1, 1, 0, 1] };
}

function dummyPair(): PairText {
  return {
    newTitle: 'alpha',
    newBody: 'alpha body',
    newProject: 'northwind',
    newType: 'best_practice',
    newTimestamp: '2026-06-01T00:00:00.000Z',
    candidateTitle: 'beta',
    candidateBody: 'beta body',
    candidateProject: 'northwind',
    candidateType: 'best_practice',
    candidateTimestamp: '2026-01-01T00:00:00.000Z',
  };
}

function card(id: string, title: string, project: string, timestamp: string): string {
  return `---\nid: ${id}\ntitle: ${title}\nproject: ${project}\ntype: best_practice\ntimestamp: '${timestamp}'\n---\nbody for ${title}\n`;
}
