import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EvalSuiteSchema, type EvalReport, type EvalSummary } from '@kmind/shared';
import { runEvalSuite, SqliteStore } from '../../packages/core/src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const knowledgeDir = path.join(repoRoot, '.kmind-knowledge', 'knowledge');
const suitePath = path.join(repoRoot, 'tests', 'eval', 'fixtures', 'kmind-vault.suite.json');

/**
 * Regression floor on the real team vault. Raise when retrieval improves;
 * never lower to make a change pass.
 */
const GATE = { recallAt5: 0.9, mrr: 0.85, focusHitRate: 0.7, ndcgAt5: 0.85 };

function pick(report: EvalReport, ablation: string): EvalSummary {
  const s = report.summaries.find((x) => x.ablation === ablation && x.view === 'current');
  if (!s) throw new Error(`missing summary ${ablation}`);
  return s;
}

describe.skipIf(!existsSync(knowledgeDir))('e2e real-vault recall gate', () => {
  let dir: string;
  let store: SqliteStore;
  let report: EvalReport;

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-vault-recall-'));
    store = new SqliteStore(path.join(dir, 'index.db'));
    await store.migrate();
    await store.rebuildFromMarkdown(knowledgeDir, { embedder: null });
    const suite = EvalSuiteSchema.parse(JSON.parse(readFileSync(suitePath, 'utf8')));
    report = await runEvalSuite({
      store,
      suite,
      ablations: ['full', 'no_vectors', 'no_graph', 'no_entities'],
      views: ['current'],
      workDir: dir,
    });
  }, 120_000);

  afterAll(() => {
    store?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('given the real vault suite when running full retrieval then recall@5 / MRR / focus clear the gate', () => {
    const full = pick(report, 'full');
    const misses = report.results
      .filter((r) => r.ablation === 'full' && r.ranked && r.firstRelevantRank === null)
      .map((r) => r.caseId);
    expect({ ...full, misses }).toMatchObject({
      rankedCases: expect.any(Number),
    });
    expect(full.recallAt5, `misses: ${misses.join(',')}`).toBeGreaterThanOrEqual(GATE.recallAt5);
    expect(full.mrr).toBeGreaterThanOrEqual(GATE.mrr);
    expect(full.ndcgAt5).toBeGreaterThanOrEqual(GATE.ndcgAt5);
    expect(full.focusHitRate).toBeGreaterThanOrEqual(GATE.focusHitRate);
  });

  it('given the vector channel when comparing with no_vectors then dense recall improves MRR', () => {
    const full = pick(report, 'full');
    const lexical = pick(report, 'no_vectors');
    expect(full.mrr).toBeGreaterThan(lexical.mrr);
  });
});
