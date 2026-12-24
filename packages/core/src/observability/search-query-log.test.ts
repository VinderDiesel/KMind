import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  appendSearchQueryLog,
  getSearchQueryLog,
  listSearchQueryLogs,
  searchQueryLogPath,
  SEARCH_QUERY_LOG_DIRNAME,
} from './search-query-log.js';

describe('appendSearchQueryLog', () => {
  let tmp: string;

  afterEach(async () => {
    if (tmp) {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('given search entry when append then writes daily jsonl under audit/search-queries', async () => {
    // given
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-search-log-'));
    const auditDir = path.join(tmp, 'audit');

    // when
    await appendSearchQueryLog(auditDir, {
      kind: 'search',
      query: '问数 SSE',
      project: 'meta-brain',
      limit: 10,
      resultCount: 2,
      topHits: [
        { id: 'k-2026-11-10-007-ce5a', score: 1.2, matchedBy: ['fulltext'] },
        { id: 'k-2026-11-10-006-ce5a', score: 0.9, matchedBy: ['graph'] },
      ],
      empty: false,
      latencyMs: 12,
      source: 'cli',
      timestamp: '2026-11-11T01:02:03.000Z',
    });

    // then
    const file = searchQueryLogPath(auditDir, '2026-11-11');
    expect(file).toContain(path.join(SEARCH_QUERY_LOG_DIRNAME, '2026-11-11.jsonl'));
    const lines = (await fs.readFile(file, 'utf8')).trim().split('\n');
    expect(lines).toHaveLength(1);
    const row = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(row.kind).toBe('search');
    expect(row.query).toBe('问数 SSE');
    expect(row.project).toBe('meta-brain');
    expect(row.resultCount).toBe(2);
    expect(row.empty).toBe(false);
    expect(row.source).toBe('cli');
    expect(typeof row.id).toBe('string');
    expect(Array.isArray(row.hits)).toBe(true);
  });

  it('given stored query log when list and get then returns drill-down fields', async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-search-log-'));
    const auditDir = path.join(tmp, 'audit');
    await appendSearchQueryLog(auditDir, {
      kind: 'pack',
      query: '检索 命中 通道',
      resultCount: 2,
      topHits: [
        {
          id: 'k-2026-12-24-005-ce5a',
          score: 1,
          title: 'RRF',
          matchedBy: ['fulltext'],
          role: 'focus',
        },
      ],
      hits: [
        {
          id: 'k-2026-12-24-005-ce5a',
          score: 1,
          title: 'RRF',
          matchedBy: ['fulltext', 'semantic'],
          role: 'focus',
        },
      ],
      empty: false,
      latencyMs: 9,
      source: 'ui',
      channels: { fulltext: 4, semantic: 3 },
      assembly: {
        mode: 'query',
        detail: 'brief',
        focusId: 'k-2026-12-24-005-ce5a',
        focusMatchedBy: ['fulltext', 'semantic'],
        alternativeIds: ['k-2026-12-24-004-ce5a'],
        relatedIds: [],
        facetTypes: ['architecture_design'],
        hints: ['intent:troubleshoot'],
      },
      timestamp: new Date().toISOString(),
    });

    const listed = await listSearchQueryLogs({ auditDir, windowHours: 24 });
    expect(listed).toHaveLength(1);
    expect(listed[0]?.assembly?.focusMatchedBy).toEqual([
      'fulltext',
      'semantic',
    ]);
    const got = await getSearchQueryLog(auditDir, listed[0]!.id!);
    expect(got?.channels?.fulltext).toBe(4);
    expect(got?.hits?.[0]?.role).toBe('focus');
  });

  it('given legacy jsonl without id when listed then assigns a stable legacy key', async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-search-log-'));
    const auditDir = path.join(tmp, 'audit');
    const day = '2026-12-24';
    const file = searchQueryLogPath(auditDir, day);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(
      file,
      `${JSON.stringify({
        kind: 'search',
        query: '旧日志',
        resultCount: 1,
        topHits: [{ id: 'k-2026-12-24-004-ce5a', score: 0.2, matchedBy: ['fulltext'] }],
        empty: false,
        latencyMs: 3,
        timestamp: '2026-12-24T01:00:00.000Z',
      })}\n`,
      'utf8',
    );
    const listed = await listSearchQueryLogs({
      auditDir,
      windowHours: 24 * 365,
      now: new Date('2026-12-24T12:00:00.000Z'),
    });
    expect(listed[0]?.id).toBe('legacy:2026-12-24:0');
    expect(listed[0]?.hits?.[0]?.matchedBy).toEqual(['fulltext']);
  });

  it('given append failure when disk unusable then does not throw', async () => {
    // given — auditDir points at a file path so mkdir fails
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-search-log-'));
    const blocker = path.join(tmp, 'not-a-dir');
    await fs.writeFile(blocker, 'x', 'utf8');

    // when / then
    await expect(
      appendSearchQueryLog(blocker, {
        kind: 'pack',
        query: 'x',
        resultCount: 0,
        topHits: [],
        empty: true,
        latencyMs: 1,
      }),
    ).resolves.toBeUndefined();
  });
});
