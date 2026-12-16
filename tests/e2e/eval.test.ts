import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  EvalReportSchema,
  EvalSuiteSchema,
  type ContextPack,
} from '@kmind/shared';
import {
  buildContextPack,
  createVault,
  runEvalSuite,
  SqliteStore,
} from '../../packages/core/src/index.js';
import { resolveContext } from '../../packages/cli/src/context.js';
import { cmdEvalRun } from '../../packages/cli/src/commands/eval.js';
import {
  basicSuitePath,
  loadBasicSuite,
  seedEvalVault,
} from '../eval/eval-fixtures.js';

const FRESH_ID = 'k-2026-10-15-004';
const CUTOFF = '2026-10-01T00:00:00.000Z';

function visibleIds(pack: ContextPack): string[] {
  const ids = new Set<string>();
  if (pack.focus) ids.add(pack.focus.id);
  for (const a of pack.alternatives) ids.add(a.id);
  for (const r of pack.related) ids.add(r.id);
  for (const n of pack.neighborhood?.nodes ?? []) ids.add(n.id);
  return [...ids];
}

describe('e2e eval suite', () => {
  let dir: string;
  let vaultRoot: string;
  let store: SqliteStore;

  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-eval-e2e-'));
    vaultRoot = path.join(dir, 'vault');
    const vault = createVault(vaultRoot);
    await vault.init();
    store = new SqliteStore(vault.indexPath);
    await store.migrate();
    await seedEvalVault(store);
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('given basic suite when run then frozen view leaks nothing and ablations degrade', async () => {
    const suite = loadBasicSuite();
    const report = await runEvalSuite({
      store,
      suite,
      now: new Date('2026-11-01T00:00:00.000Z'),
      workDir: dir,
    });

    expect(report.summaries).toHaveLength(8);
    expect(report.results).toHaveLength(24);

    // Frozen view: zero future leak across every case and summary.
    for (const s of report.summaries.filter((x) => x.view === 'frozen')) {
      expect(s.futureLeakCount).toBe(0);
    }
    expect(
      report.results
        .filter((r) => r.view === 'frozen')
        .every((r) => r.futureLeak === false),
    ).toBe(true);

    // Full layer current view: all 3 pre-cutoff cases hit focus + anchors.
    const fullCurrent = report.summaries.find(
      (s) => s.view === 'current' && s.ablation === 'full',
    )!;
    expect(fullCurrent.focusHitRate).toBe(1);
    expect(fullCurrent.anchorHitRate).toBe(1);

    // Frozen packs never include the post-cutoff card.
    for (const evalCase of suite.cases) {
      const frozenPack = await buildContextPack(store, {
        query: evalCase.query,
        project: evalCase.project,
        asOf: CUTOFF,
        auditLog: false,
      });
      expect(visibleIds(frozenPack)).not.toContain(FRESH_ID);
    }

    // Current packs see the post-cutoff card (focus or neighbor).
    const freshCurrent = await buildContextPack(store, {
      query: '增量吸收',
      project: 'kmind',
      auditLog: false,
    });
    expect(freshCurrent.focus?.id).toBe(FRESH_ID);
    const archCurrent = await buildContextPack(store, {
      query: 'buildContextPack',
      project: 'kmind',
      auditLog: false,
    });
    expect(visibleIds(archCurrent)).toContain(FRESH_ID);

    // Ablations degrade in a fixed order relative to full.
    const noLessons = report.summaries.find(
      (s) => s.view === 'current' && s.ablation === 'no_lessons',
    )!;
    expect(noLessons.focusHitRate).toBeLessThan(fullCurrent.focusHitRate);
    const noSemantics = report.summaries.find(
      (s) => s.view === 'current' && s.ablation === 'no_semantics',
    )!;
    expect(noSemantics.focusHitRate).toBeLessThan(fullCurrent.focusHitRate);
    const noAnchors = report.summaries.find(
      (s) => s.view === 'current' && s.ablation === 'no_anchors',
    )!;
    expect(noAnchors.anchorHitRate).toBeLessThan(fullCurrent.anchorHitRate);
  });

  it('given agent-efficiency suite when run then empty hands guided and gate passes', async () => {
    const suitePath = path.join(
      path.dirname(new URL(import.meta.url).pathname),
      '..',
      'eval',
      'fixtures',
      'agent-efficiency.suite.json',
    );
    const suite = EvalSuiteSchema.parse(
      JSON.parse(readFileSync(suitePath, 'utf8')),
    );
    const report = await runEvalSuite({
      store,
      suite,
      now: new Date('2026-11-01T00:00:00.000Z'),
      workDir: dir,
      ablations: ['full'],
      views: ['current'],
    });
    const s = report.summaries[0]!;
    expect(s.emptyWithGuidanceRate).toBe(1);
    expect(s.focusHitRate).toBeGreaterThanOrEqual(
      suite.thresholds!.focusHitRate!,
    );
    expect(s.avgPackChars).toBeLessThanOrEqual(
      suite.thresholds!.maxAvgPackChars!,
    );
    for (const r of report.results) {
      if (r.empty) expect(r.hasGuidance).toBe(true);
    }
  });

  it('given impossible threshold when eval run then GATE_FAIL and non-zero exit', async () => {
    const suitePath = path.join(
      path.dirname(new URL(import.meta.url).pathname),
      '..',
      'eval',
      'fixtures',
      'agent-efficiency.suite.json',
    );
    const suite = JSON.parse(readFileSync(suitePath, 'utf8')) as {
      thresholds: { focusHitRate: number };
    };
    suite.thresholds.focusHitRate = 1; // 2 empty cases make 100% impossible.
    const badPath = path.join(dir, 'bad-gate.suite.json');
    writeFileSync(badPath, JSON.stringify(suite), 'utf8');

    const ctx = await resolveContext({ vault: vaultRoot, json: true });
    const outSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const exitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation(((code?: number) => {
        throw new Error(`exit:${code}`);
      }) as never);
    try {
      await cmdEvalRun({ ...ctx, json: true }, { suite: badPath });
      expect.unreachable('gate should exit non-zero');
    } catch (err) {
      expect(String(err)).toMatch(/exit:/);
    } finally {
      const out = outSpy.mock.calls.map((c) => String(c[0])).join('');
      outSpy.mockRestore();
      exitSpy.mockRestore();
      ctx.store.close();
      expect(out).toContain('"pass":false');
      expect(out).toContain('focusHitRate');
    }
  });

  it('given kmind eval run then JSON output parses as EvalReport', async () => {
    const ctx = await resolveContext({ vault: vaultRoot, json: true });
    const spy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true);
    try {
      await cmdEvalRun(
        { ...ctx, json: true },
        { suite: basicSuitePath(), ablations: 'full', views: 'frozen' },
      );
      const out = spy.mock.calls.map((c) => String(c[0])).join('');
      const parsed = EvalReportSchema.parse(JSON.parse(out));
      expect(parsed.suite).toBe('basic');
      expect(parsed.summaries).toHaveLength(1);
      expect(parsed.summaries[0]!.view).toBe('frozen');
      expect(parsed.summaries[0]!.ablation).toBe('full');
      expect(parsed.summaries[0]!.futureLeakCount).toBe(0);
      expect(parsed.results).toHaveLength(3);
    } finally {
      spy.mockRestore();
      ctx.store.close();
    }
  });
});
