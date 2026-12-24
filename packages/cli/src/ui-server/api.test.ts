import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createKnowledgeAsset, resetFactoryCounters } from '@kmind/shared';
import { appendSearchQueryLog, createVault, SqliteStore } from '@kmind/core';

// Platform verify subprocesses must never run from UI poll routes.
vi.mock('node:child_process', () => ({
  execFile: vi.fn(
    (_bin: string, _args: string[], _opts: unknown, cb: (e?: Error) => void) =>
      cb?.(new Error('verify command disabled in tests')),
  ),
}));
import { clearUiHealthCache, handleUiApi } from './api.js';

describe('handleUiApi', () => {
  let dir: string;
  let store: SqliteStore;
  let vault: ReturnType<typeof createVault>;

  beforeEach(async () => {
    resetFactoryCounters();
    clearUiHealthCache();
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-ui-api-'));
    vault = createVault(path.join(dir, 'vault'));
    await vault.init();
    store = new SqliteStore(vault.indexPath);
    await store.migrate();
    const a = createKnowledgeAsset({
      id: 'k-2026-01-01-001',
      title: 'advisory lock',
      type: 'pitfall',
    });
    const b = createKnowledgeAsset({
      id: 'k-2026-01-01-002',
      title: 'redis alternative',
      type: 'best_practice',
    });
    b.related = [a.id];
    await store.upsertAsset(a);
    await store.upsertAsset(b);
  });

  afterEach(() => {
    store.close();
    clearUiHealthCache();
    rmSync(dir, { recursive: true, force: true });
  });

  it('given status when GET then returns assetCount', async () => {
    const res = await handleUiApi(
      { vault, store },
      'GET',
      '/api/status',
      new URLSearchParams(),
    );
    expect(res.status).toBe(200);
    expect((res.body as { assetCount: number }).assetCount).toBe(2);
  });

  it('given assets when GET then lists without query', async () => {
    const res = await handleUiApi(
      { vault, store },
      'GET',
      '/api/assets',
      new URLSearchParams({ limit: '10' }),
    );
    expect(res.status).toBe(200);
    const body = res.body as { results: Array<{ id: string }> };
    expect(body.results.length).toBe(2);
  });

  it('given stored query log when GET /api/search-queries then lists and drills down', async () => {
    await appendSearchQueryLog(vault.auditDir, {
      kind: 'search',
      query: 'advisory',
      resultCount: 1,
      topHits: [
        {
          id: 'k-2026-01-01-001',
          score: 0.8,
          matchedBy: ['fulltext'],
          title: 'advisory lock',
        },
      ],
      hits: [
        {
          id: 'k-2026-01-01-001',
          score: 0.8,
          matchedBy: ['fulltext'],
          title: 'advisory lock',
          role: 'result',
        },
      ],
      empty: false,
      latencyMs: 4,
      source: 'ui',
      channels: { fulltext: 1 },
    });
    const listed = await handleUiApi(
      { vault, store },
      'GET',
      '/api/search-queries',
      new URLSearchParams({ hours: '24' }),
    );
    expect(listed.status).toBe(200);
    const body = listed.body as {
      queries: Array<{ id: string; query: string }>;
    };
    expect(body.queries[0]?.query).toBe('advisory');
    const detail = await handleUiApi(
      { vault, store },
      'GET',
      `/api/search-queries/${encodeURIComponent(body.queries[0]!.id)}`,
      new URLSearchParams(),
    );
    expect(detail.status).toBe(200);
    const row = detail.body as {
      channels?: { fulltext?: number };
      hits?: Array<{ matchedBy?: string[] }>;
    };
    expect(row.channels?.fulltext).toBe(1);
    expect(row.hits?.[0]?.matchedBy).toEqual(['fulltext']);
  });

  it('given search when GET then returns hits', async () => {
    const res = await handleUiApi(
      { vault, store },
      'GET',
      '/api/search',
      new URLSearchParams({ q: 'advisory' }),
    );
    expect(res.status).toBe(200);
    const body = res.body as { results: Array<{ id: string }> };
    expect(body.results.some((r) => r.id === 'k-2026-01-01-001')).toBe(true);
  });

  it('given ego when GET then returns hop graph', async () => {
    const res = await handleUiApi(
      { vault, store },
      'GET',
      '/api/ego/k-2026-01-01-002',
      new URLSearchParams({ depth: '1' }),
    );
    expect(res.status).toBe(200);
    const body = res.body as {
      focusId: string;
      nodes: Array<{ id: string; hop: number }>;
      links: unknown[];
    };
    expect(body.focusId).toBe('k-2026-01-01-002');
    expect(body.nodes.length).toBeGreaterThanOrEqual(2);
    expect(body.nodes.find((n) => n.id === 'k-2026-01-01-002')?.hop).toBe(0);
  });

  it('given missing asset when GET ego then 404', async () => {
    const res = await handleUiApi(
      { vault, store },
      'GET',
      '/api/ego/k-2099-01-01-001',
      new URLSearchParams(),
    );
    expect(res.status).toBe(404);
  });

  it('given POST when any route then 405', async () => {
    const res = await handleUiApi(
      { vault, store },
      'POST',
      '/api/status',
      new URLSearchParams(),
    );
    expect(res.status).toBe(405);
  });

  it('given coverage without project when GET then 400', async () => {
    const res = await handleUiApi(
      { vault, store },
      'GET',
      '/api/coverage',
      new URLSearchParams(),
    );
    expect(res.status).toBe(400);
  });

  it('given coverage with project when GET then returns summary', async () => {
    const b = createKnowledgeAsset({
      id: 'k-2026-01-01-011',
      title: '广银 P0 护栏',
      type: 'architecture_design',
      project: 'meta-brain',
      body: [
        '## 实现方式',
        '1. 在 `src/A.java` 的 `foo` 落地。',
        '2. 命令 `pnpm test`',
        '## 注意事项',
        '- 失败时看 Trace',
        '## 红线规避',
        '- 禁止跳过澄清',
        '## 代码锚点',
        '- `src/A.java` · `foo` · method',
        '',
        '额外核对：对账与回归样例表登记，避免目录级空文。'.repeat(8),
      ].join('\n'),
    });
    const a = createKnowledgeAsset({
      id: 'k-2026-01-01-010',
      title: '广银落地总览',
      type: 'architecture_design',
      project: 'meta-brain',
      related: [b.id],
      body: '## 红线规避\n- 禁止空总览\n\n导航',
    });
    await store.upsertAsset(b);
    await store.upsertAsset(a);
    const res = await handleUiApi(
      { vault, store },
      'GET',
      '/api/coverage',
      new URLSearchParams({ project: 'meta-brain', topic: '广银' }),
    );
    expect(res.status).toBe(200);
    const body = res.body as {
      project: string;
      complete: boolean;
      summary: string;
      nextActions: string[];
    };
    expect(body.project).toBe('meta-brain');
    expect(typeof body.complete).toBe('boolean');
    expect(body.summary.length).toBeGreaterThan(0);
    expect(Array.isArray(body.nextActions)).toBe(true);
  });

  it('given graph when GET then returns global mode nodes', async () => {
    const res = await handleUiApi(
      { vault, store },
      'GET',
      '/api/graph',
      new URLSearchParams({ cap: '50' }),
    );
    expect(res.status).toBe(200);
    const body = res.body as {
      mode: string;
      nodes: Array<{ id: string }>;
      links: unknown[];
    };
    expect(body.mode).toBe('global');
    expect(body.nodes.length).toBe(2);
    expect(body.links.length).toBeGreaterThanOrEqual(1);
  });

  it('given health with rule filter when GET then scopes issues', async () => {
    const all = await handleUiApi(
      { vault, store },
      'GET',
      '/api/health',
      new URLSearchParams(),
    );
    expect(all.status).toBe(200);
    const allBody = all.body as {
      issues: Array<{ rule: string }>;
      totalIssueCount: number;
    };
    const rule = allBody.issues[0]?.rule;
    if (!rule) {
      expect(allBody.totalIssueCount).toBe(0);
      return;
    }
    const filtered = await handleUiApi(
      { vault, store },
      'GET',
      '/api/health',
      new URLSearchParams({ rule }),
    );
    const body = filtered.body as {
      issues: Array<{ rule: string }>;
      issueCount: number;
    };
    expect(body.issues.every((i) => i.rule === rule)).toBe(true);
  });
});

describe('handleUiApi plugins/ingest/stats', () => {
  let dir: string;
  let store: SqliteStore;
  let vault: ReturnType<typeof createVault>;

  beforeEach(async () => {
    resetFactoryCounters();
    clearUiHealthCache();
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-ui-api2-'));
    vault = createVault(path.join(dir, 'vault'));
    await vault.init();
    store = new SqliteStore(vault.indexPath);
    await store.migrate();
  });

  afterEach(() => {
    store.close();
    clearUiHealthCache();
    rmSync(dir, { recursive: true, force: true });
  });

  it('given plugins when GET then returns builtin platforms with doctor summary', async () => {
    const execMock = vi.mocked(execFile);
    execMock.mockClear();
    const res = await handleUiApi(
      { vault, store },
      'GET',
      '/api/plugins',
      new URLSearchParams(),
    );
    expect(execMock).not.toHaveBeenCalled();
    expect(res.status).toBe(200);
    const body = res.body as {
      platforms: Array<{
        id: string;
        kind: string;
        installed: boolean;
        doctor: { ok: boolean };
      }>;
    };
    const ids = body.platforms.map((p) => p.id).sort();
    expect(ids).toContain('openclaw');
    expect(ids).toContain('hermes');
    expect(ids).toContain('deepseek-harness');
    for (const p of body.platforms) {
      expect(typeof p.kind).toBe('string');
      expect(typeof p.doctor.ok).toBe('boolean');
    }
  });

  it('given empty vault when GET /api/ingest then zero-valued report', async () => {
    const res = await handleUiApi(
      { vault, store },
      'GET',
      '/api/ingest',
      new URLSearchParams(),
    );
    expect(res.status).toBe(200);
    const body = res.body as {
      enabled: boolean;
      policy: string;
      sources: unknown[];
      today: { ingestedCount: number; candidateCount: number };
      runs: { lastOk?: boolean } | null;
      degradedFromAuto: boolean;
    };
    expect(body.enabled).toBe(false);
    expect(body.policy).toBe('draft');
    expect(body.sources).toEqual([]);
    expect(body.today.ingestedCount).toBe(0);
    expect(body.today.candidateCount).toBe(0);
    expect(body.runs).toBeNull();
    expect(body.degradedFromAuto).toBe(false);
  });

  it('given state + digest when GET /api/ingest then reports watermarks and today counts', async () => {
    const fsMod = await import('node:fs');
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const digestDir = path.join(vault.auditDir, 'proposals');
    fsMod.mkdirSync(digestDir, { recursive: true });
    fsMod.writeFileSync(
      path.join(digestDir, `ingest-${today}.json`),
      JSON.stringify({
        version: '1',
        items: [
          { platform: 'fake', sessionId: 's1', rawPath: '/r/s1.jsonl', messageCount: 5, redactionHits: 0, status: 'draft' },
          { platform: 'fake', sessionId: 's2', rawPath: '/r/s2.jsonl', messageCount: 6, redactionHits: 1, status: 'pending-review' },
        ],
      }),
    );
    fsMod.writeFileSync(
      path.join(vault.auditDir, 'ingest-state.json'),
      JSON.stringify({
        version: '1',
        watermarks: {
          'fake::s1': { platform: 'fake', sessionId: 's1', rawPath: '/r/s1.jsonl', size: 100, mtime: new Date().toISOString(), lastMessageIdx: 4, updatedAt: new Date().toISOString() },
        },
        lastRunAt: new Date().toISOString(),
      }),
    );
    const cfg = await vault.getConfig();
    cfg.ingest.enabled = true;
    cfg.ingest.sources = [{ platform: 'fake', glob: '~/fake/**/*.jsonl', format: 'plain-jsonl' }];
    await vault.saveConfig(cfg);

    const res = await handleUiApi(
      { vault, store },
      'GET',
      '/api/ingest',
      new URLSearchParams(),
    );
    expect(res.status).toBe(200);
    const body = res.body as {
      enabled: boolean;
      today: { ingestedCount: number; candidateCount: number };
      sources: Array<{ platform: string; watermarks: Array<{ sessionId: string }> }>;
      lastRunAt: string | null;
    };
    expect(body.enabled).toBe(true);
    expect(body.today.ingestedCount).toBe(2);
    expect(body.today.candidateCount).toBe(1);
    expect(body.sources).toHaveLength(1);
    expect(body.sources[0]!.watermarks[0]?.sessionId).toBe('s1');
    expect(body.lastRunAt).toBeTruthy();
  });

  it('given corrupt digest when GET /api/ingest then treats as empty', async () => {
    const fsMod = await import('node:fs');
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const digestDir = path.join(vault.auditDir, 'proposals');
    fsMod.mkdirSync(digestDir, { recursive: true });
    fsMod.writeFileSync(path.join(digestDir, `ingest-${today}.json`), '{oops');
    const res = await handleUiApi(
      { vault, store },
      'GET',
      '/api/ingest',
      new URLSearchParams(),
    );
    expect(res.status).toBe(200);
    const body = res.body as { today: { ingestedCount: number } };
    expect(body.today.ingestedCount).toBe(0);
  });
});

describe('handleUiApi /api/stats', () => {
  let dir: string;
  let store: SqliteStore;
  let vault: ReturnType<typeof createVault>;

  beforeEach(async () => {
    resetFactoryCounters();
    clearUiHealthCache();
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-ui-stats-'));
    vault = createVault(path.join(dir, 'vault'));
    await vault.init();
    store = new SqliteStore(vault.indexPath);
    await store.migrate();
  });

  afterEach(() => {
    store.close();
    clearUiHealthCache();
    rmSync(dir, { recursive: true, force: true });
  });

  async function seedAsset(type: 'pitfall' | 'best_practice'): Promise<void> {
    const { createKnowledgeAsset } = await import('@kmind/shared');
    const a = createKnowledgeAsset({
      id: `k-2026-01-01-${String(store ? 0 : 0)}-${type}`,
      title: `asset-${type}`,
      type,
    });
    a.timestamp = new Date().toISOString();
    await store.upsertAsset(a);
  }

  it('given two assets when GET /api/stats then counts by type and recent', async () => {
    await seedAsset('pitfall');
    await seedAsset('best_practice');
    const res = await handleUiApi(
      { vault, store },
      'GET',
      '/api/stats',
      new URLSearchParams(),
    );
    expect(res.status).toBe(200);
    const body = res.body as {
      scope: string;
      personalAvailable: boolean;
      totals: { assets: number };
      byType: Record<string, number>;
      byProject: Record<string, number>;
      recent: { d7: number; d30: number };
      health: { issueCount: number; byRule: Record<string, number> };
      pendingReview: { ingestDigest: number; experienceCandidates: number };
      recall: { totals?: { queries: number } };
    };
    expect(body.scope).toBe('project');
    expect(body.totals.assets).toBe(2);
    expect(body.byType.pitfall).toBe(1);
    expect(body.byType.best_practice).toBe(1);
    expect(body.recent.d7).toBeGreaterThanOrEqual(2);
    expect(body.recent.d30).toBeGreaterThanOrEqual(2);
    expect(typeof body.health.issueCount).toBe('number');
    expect(typeof body.recall).toBe('object');
  });

  it('given empty vault when GET /api/stats then all zeros without error', async () => {
    const res = await handleUiApi(
      { vault, store },
      'GET',
      '/api/stats',
      new URLSearchParams(),
    );
    expect(res.status).toBe(200);
    const body = res.body as { totals: { assets: number }; recent: { d7: number } };
    expect(body.totals.assets).toBe(0);
    expect(body.recent.d7).toBe(0);
    // E1: field snapshot must stay stable across empty/filled/fusion forms.
    expect(Object.keys(body).sort()).toEqual([
      'byProject',
      'byType',
      'health',
      'pendingReview',
      'personalAvailable',
      'recall',
      'recent',
      'scope',
      'totals',
    ]);
  });

  it('given fusion scope with personal vault when GET /api/stats then sums both', async () => {
    await seedAsset('pitfall');
    // Seed a personal vault with one asset under the same tmpdir HOME.
    const home = path.dirname(path.dirname(vault.root));
    const { createVault: cv, SqliteStore: SS, resolvePersonalVaultRoot } = await import('@kmind/core');
    const personalRoot = await resolvePersonalVaultRoot({ homedir: home });
    const pv = cv(personalRoot);
    await pv.init();
    const ps = new SS(pv.indexPath);
    await ps.migrate();
    const { createKnowledgeAsset } = await import('@kmind/shared');
    await ps.upsertAsset(
      createKnowledgeAsset({ id: 'k-2026-01-02-001', title: 'personal card', type: 'outcome' }),
    );
    try {
      const res = await handleUiApi(
        { vault, store },
        'GET',
        '/api/stats',
        new URLSearchParams({ scope: 'fusion', homedir: home }),
      );
      expect(res.status).toBe(200);
      const body = res.body as {
        scope: string;
        personalAvailable: boolean;
        totals: { assets: number };
      };
      expect(body.scope).toBe('fusion');
      expect(body.personalAvailable).toBe(true);
      expect(body.totals.assets).toBe(2);
    } finally {
      ps.close();
    }
  });

  it('given fusion scope without personal vault when GET then personalAvailable false', async () => {
    const home = path.join(mkdtempSync(path.join(tmpdir(), 'kmind-empty-home-')));
    try {
      const res = await handleUiApi(
        { vault, store },
        'GET',
        '/api/stats',
        new URLSearchParams({ scope: 'fusion', homedir: home }),
      );
      expect(res.status).toBe(200);
      const body = res.body as { personalAvailable: boolean; totals: { assets: number } };
      expect(body.personalAvailable).toBe(false);
      expect(body.totals.assets).toBe(0);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('handleUiApi fusion graph', () => {
  let dir: string;
  let home: string;
  let store: SqliteStore;
  let vault: ReturnType<typeof createVault>;

  beforeEach(async () => {
    resetFactoryCounters();
    clearUiHealthCache();
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-ui-fusion-'));
    home = path.join(dir, 'home');
    vault = createVault(path.join(dir, 'vault'));
    await vault.init();
    store = new SqliteStore(vault.indexPath);
    await store.migrate();
    const a = createKnowledgeAsset({
      id: 'k-2026-01-01-001',
      title: 'project card',
      type: 'pitfall',
      project: 'alpha',
    });
    await store.upsertAsset(a);
  });

  afterEach(() => {
    store.close();
    clearUiHealthCache();
    rmSync(dir, { recursive: true, force: true });
  });

  async function seedPersonal(): Promise<SqliteStore> {
    const { resolvePersonalVaultRoot } = await import('@kmind/core');
    const personalRoot = await resolvePersonalVaultRoot({ homedir: home });
    const pv = createVault(personalRoot);
    await pv.init();
    const ps = new SqliteStore(pv.indexPath);
    await ps.migrate();
    await ps.upsertAsset(
      createKnowledgeAsset({
        id: 'k-2026-02-01-001',
        title: 'personal card',
        type: 'outcome',
      }),
    );
    return ps;
  }

  it('given scope=fusion when GET /api/graph then nodes carry vault and include personal', async () => {
    const ps = await seedPersonal();
    try {
      const res = await handleUiApi(
        { vault, store },
        'GET',
        '/api/graph',
        new URLSearchParams({ scope: 'fusion', homedir: home, cap: '50' }),
      );
      expect(res.status).toBe(200);
      const body = res.body as {
        mode: string;
        vaults: { project: boolean; personal: boolean };
        nodes: Array<{ id: string; vault?: string }>;
      };
      expect(body.mode).toBe('fusion');
      expect(body.vaults).toEqual({ project: true, personal: true });
      expect(body.nodes.every((n) => n.vault === 'project' || n.vault === 'personal')).toBe(
        true,
      );
      expect(body.nodes.some((n) => n.vault === 'personal')).toBe(true);
    } finally {
      ps.close();
    }
  });

  it('given no personal vault when GET /api/graph?scope=fusion then 200 single vault', async () => {
    const res = await handleUiApi(
      { vault, store },
      'GET',
      '/api/graph',
      new URLSearchParams({ scope: 'fusion', homedir: home, cap: '50' }),
    );
    expect(res.status).toBe(200);
    const body = res.body as {
      vaults: { project: boolean; personal: boolean };
      nodes: Array<{ vault?: string }>;
    };
    expect(body.vaults.personal).toBe(false);
    expect(body.nodes.length).toBeGreaterThan(0);
    expect(body.nodes.every((n) => n.vault === 'project')).toBe(true);
  });

  it('given vault=personal when GET /api/ego then opens personal asset', async () => {
    const ps = await seedPersonal();
    try {
      const res = await handleUiApi(
        { vault, store },
        'GET',
        '/api/ego/k-2026-02-01-001',
        new URLSearchParams({ vault: 'personal', homedir: home }),
      );
      expect(res.status).toBe(200);
      const body = res.body as {
        focusId: string;
        nodes: Array<{ id: string; vault?: string }>;
      };
      expect(body.focusId).toBe('k-2026-02-01-001');
      expect(body.nodes[0]?.vault).toBe('personal');
    } finally {
      ps.close();
    }
  });

  it('given personal-only asset when GET /api/assets with scope=fusion then falls back', async () => {
    const ps = await seedPersonal();
    try {
      const res = await handleUiApi(
        { vault, store },
        'GET',
        '/api/assets/k-2026-02-01-001',
        new URLSearchParams({ scope: 'fusion', homedir: home }),
      );
      expect(res.status).toBe(200);
      const body = res.body as { id: string; title: string };
      expect(body.id).toBe('k-2026-02-01-001');
      expect(body.title).toBe('personal card');

      const missing = await handleUiApi(
        { vault, store },
        'GET',
        '/api/assets/k-2026-02-01-001',
        new URLSearchParams({ homedir: home }),
      );
      expect(missing.status).toBe(404);
    } finally {
      ps.close();
    }
  });

  it('given personal-only asset when GET /api/ego/:id/health with scope=fusion then 200', async () => {
    const ps = await seedPersonal();
    try {
      const res = await handleUiApi(
        { vault, store },
        'GET',
        '/api/ego/k-2026-02-01-001/health',
        new URLSearchParams({ scope: 'fusion', homedir: home, depth: '1' }),
      );
      expect(res.status).toBe(200);
      const body = res.body as { focusId: string; issues: unknown[] };
      expect(body.focusId).toBe('k-2026-02-01-001');
      expect(Array.isArray(body.issues)).toBe(true);
    } finally {
      ps.close();
    }
  });
});
