import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createVault, type Vault } from '@kmind/core';
import type { AppContext } from '../context.js';
import {
  analyzeDshTrace,
  clampTraceLimit,
  cmdTraceDsh,
  summarizeDshTraces,
  type DshTraceReport,
} from './trace-dsh.js';
import type { DshSessionTrace } from '@kmind/shared';

const KMIND_PACK_CALL = {
  name: 'kmind_pack',
  turn: 0,
  step: 2,
  argsBytes: 12,
  resultBytes: 400,
  t: '2026-12-14T02:10:00.000Z',
};

const TRACE_WITH_KMIND: DshSessionTrace = {
  turns: 2,
  steps: 6,
  toolCalls: [
    { name: 'read', turn: 0, step: 0, argsBytes: 10, resultBytes: 100, t: '2026-12-14T02:00:01.000Z' },
    { name: 'grep', turn: 0, step: 1, argsBytes: 8, resultBytes: 50, t: '2026-12-14T02:05:00.000Z' },
    KMIND_PACK_CALL,
    { name: 'read', turn: 1, step: 3, argsBytes: 9, resultBytes: 80, t: '2026-12-14T02:20:00.000Z' },
  ],
  injectedCount: 3,
  injectedBytes: 1200,
  kmindCalls: [KMIND_PACK_CALL],
  model: 'deepseek-v3',
  contextWindow: 128000,
  startedAt: '2026-12-14T02:00:00.000Z',
  endedAt: '2026-12-14T03:00:00.000Z',
};

const TRACE_WITHOUT_KMIND: DshSessionTrace = {
  turns: 3,
  steps: 9,
  toolCalls: [
    { name: 'read', turn: 0, step: 0, argsBytes: 10, resultBytes: 100, t: '2026-12-14T04:00:01.000Z' },
    { name: 'bash', turn: 0, step: 1, argsBytes: 20, resultBytes: 300, t: '2026-12-14T04:01:00.000Z' },
    { name: 'glob', turn: 0, step: 2, argsBytes: 14, resultBytes: 60, t: '2026-12-14T04:02:00.000Z' },
    { name: 'grep', turn: 1, step: 4, argsBytes: 11, resultBytes: 90, t: '2026-12-14T04:04:00.000Z' },
    { name: 'read', turn: 1, step: 5, argsBytes: 9, resultBytes: 70, t: '2026-12-14T04:05:00.000Z' },
    { name: 'find', turn: 2, step: 6, argsBytes: 13, resultBytes: 40, t: '2026-12-14T04:06:00.000Z' },
  ],
  injectedCount: 1,
  injectedBytes: 200,
  kmindCalls: [],
  startedAt: '2026-12-14T04:00:00.000Z',
  endedAt: '2026-12-14T05:00:00.000Z',
};

describe('cmdTraceDsh', () => {
  let dir: string;
  let vault: Vault;

  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-cli-trace-'));
    vault = createVault(path.join(dir, 'vault'));
    await vault.init();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function writeTrace(relDir: string, session: string, body: unknown): void {
    const file = path.join(
      vault.rawDir,
      'sessions',
      'deepseek-harness',
      relDir,
      `${session}.trace.json`,
    );
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(body), 'utf8');
  }

  function jsonCtx(): AppContext {
    return { vault, json: true } as AppContext;
  }

  async function runCapture(
    ctx: AppContext,
    options: { limit?: number; json?: boolean } = {},
  ): Promise<string> {
    const chunks: Buffer[] = [];
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      chunks.push(Buffer.from(chunk));
      return true;
    }) as typeof process.stdout.write;
    try {
      await cmdTraceDsh(ctx, options);
    } finally {
      process.stdout.write = origWrite;
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  it('given kmind and non-kmind traces when json then per-session rows and summary', async () => {
    writeTrace('projA', 'sess-a', TRACE_WITH_KMIND);
    writeTrace('projB', 'sess-b', TRACE_WITHOUT_KMIND);
    writeTrace('projB', 'bad', { nope: true });

    const out = await runCapture(jsonCtx());
    const report = JSON.parse(out) as DshTraceReport;
    expect(report.status).toBe('ok');
    expect(report.total).toBe(2);
    expect(report.invalidFiles).toBe(1);
    // Newest endedAt first.
    expect(report.sessions.map((s) => s.session)).toEqual(['sess-b', 'sess-a']);

    const a = report.sessions[1]!;
    expect(a).toMatchObject({
      session: 'sess-a',
      model: 'deepseek-v3',
      turns: 2,
      steps: 6,
      kmindCallCount: 1,
      kmindToolNames: ['kmind_pack'],
      firstKmindStep: 2,
      exploreCallsBefore: 2,
      exploreCallsAfter: 1,
      injectedCount: 3,
      injectedBytes: 1200,
    });
    const b = report.sessions[0]!;
    expect(b).toMatchObject({
      firstKmindStep: null,
      exploreCallsBefore: 0,
      exploreCallsAfter: 6,
      kmindCallCount: 0,
    });

    expect(report.summary).toMatchObject({
      sessions: 2,
      withKmind: 1,
      withoutKmind: 1,
      avgExploreCallsWithKmind: 3,
      avgExploreCallsWithoutKmind: 6,
      avgStepsWithKmind: 6,
      avgStepsWithoutKmind: 9,
    });
    expect(report.summary.caveat).toContain('非因果');
  });

  it('given limit when json then shown truncated but summary keeps all', async () => {
    writeTrace('', 'sess-a', TRACE_WITH_KMIND);
    writeTrace('', 'sess-b', TRACE_WITHOUT_KMIND);
    const report = JSON.parse(
      await runCapture(jsonCtx(), { limit: 1 }),
    ) as DshTraceReport;
    expect(report.shown).toBe(1);
    expect(report.sessions).toHaveLength(1);
    expect(report.sessions[0]!.session).toBe('sess-b');
    expect(report.summary.sessions).toBe(2);
  });

  it('given no trace files when human mode then friendly ingest hint', async () => {
    const out = await runCapture({ vault, json: false } as AppContext);
    expect(out).toContain('.trace.json');
    expect(out).toContain('kmind ingest');
  });

  it('given analyzeDshTrace with unknown tool names when analyze then not counted as explore', () => {
    const row = analyzeDshTrace('s', {
      ...TRACE_WITHOUT_KMIND,
      toolCalls: [
        { name: 'edit_file', turn: 0, step: 0, argsBytes: 5, resultBytes: 5, t: '2026-12-14T04:00:01.000Z' },
      ],
    });
    expect(row.exploreCallsBefore + row.exploreCallsAfter).toBe(0);
  });

  it('given empty rows when summarize then zero groups without averages', () => {
    const summary = summarizeDshTraces([]);
    expect(summary.sessions).toBe(0);
    expect(summary.avgExploreCallsWithKmind).toBeUndefined();
    expect(summary.avgExploreCallsWithoutKmind).toBeUndefined();
  });

  it('given limit values when clamp then default 20 and max 1000', () => {
    expect(clampTraceLimit(undefined)).toBe(20);
    expect(clampTraceLimit(0)).toBe(20);
    expect(clampTraceLimit(NaN)).toBe(20);
    expect(clampTraceLimit(5)).toBe(5);
    expect(clampTraceLimit(9999)).toBe(1000);
  });
});
