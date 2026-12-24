import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createVault,
  SqliteStore,
  createQueryEngine,
  createScopedQueryEngine,
  MarkdownStore,
  SEARCH_QUERY_LOG_DIRNAME,
} from '@kmind/core';
import type { KnowledgeAsset } from '@kmind/shared';

function stubAsset(
  partial: Partial<KnowledgeAsset> &
    Pick<KnowledgeAsset, 'id' | 'title' | 'project' | 'type' | 'body'>,
): KnowledgeAsset {
  return {
    status: 'reviewed',
    confidence: 0.9,
    timestamp: new Date().toISOString(),
    ontologyClass: 'Practice',
    expiresAt: null,
    source: {
      terminal: 'manual',
      rawPath: 'manual/x.jsonl',
      capturedAt: new Date().toISOString(),
    },
    context: {
      problem: partial.title,
      alternatives: [],
      decision: partial.title,
      rationale: 'e2e fixture',
      tradeOffs: [],
    },
    tags: [],
    related: [],
    links: [],
    metadata: {},
    ...partial,
  } as KnowledgeAsset;
}

describe('e2e multi-vault recall', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'kmind-e2e-mv-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('fuses project + personal hits with vault labels', async () => {
    const projectDir = path.join(root, 'proj', '.kmind-knowledge');
    const personalDir = path.join(root, 'personal');
    mkdirSync(path.dirname(projectDir), { recursive: true });

    const projectVault = createVault(projectDir);
    await projectVault.init();
    const personalVault = createVault(personalDir);
    await personalVault.init();

    const projectStore = new SqliteStore(projectVault.indexPath);
    await projectStore.migrate();
    const personalStore = new SqliteStore(personalVault.indexPath);
    await personalStore.migrate();

    const projectMd = new MarkdownStore(projectVault.knowledgeDir);
    const personalMd = new MarkdownStore(personalVault.knowledgeDir);

    const projectCard = stubAsset({
      id: 'k-2026-12-11-001-a001',
      title: '项目内多请求并行拉取实现',
      type: 'architecture_design',
      project: 'demo',
      body: [
        '## 实现方式',
        '在 `src/api/batch.ts` 的 `fetchBatch` 中对无依赖请求做并行 await。',
        '1. 收集待拉取 id',
        '2. Promise.all 并行多请求',
        '3. 映射结果',
        '',
        '## 注意事项',
        '注意分页与超时。',
        '',
        '## 红线规避',
        '禁止无界扇出。',
        '',
        '## 代码锚点',
        '- `src/api/batch.ts` · `fetchBatch` · function',
      ].join('\n'),
    });
    const personalCard = stubAsset({
      id: 'k-2026-12-11-001-b002',
      title: '多独立请求并行化：消除串行 await 瀑布',
      type: 'best_practice',
      project: 'personal',
      body: [
        '## 适用场景',
        '多个互不依赖的 HTTP 请求串行 await 导致尾延迟。',
        '',
        '## 适用边界',
        '有硬依赖时不能无上限并行。',
        '',
        '## 实现方式',
        '使用 Promise.all 并行无依赖请求。',
        '1. 画依赖图',
        '2. Promise.all',
        '3. 测 P95',
        '',
        '## 注意事项',
        '注意下游限流。',
        '',
        '## 红线规避',
        '禁止无上限并发。',
      ].join('\n'),
      metadata: {
        language: 'typescript',
        industry: 'general',
        scenario: '多请求串行 await 瀑布',
      },
    });

    await projectMd.write(projectCard);
    await personalMd.write(personalCard);
    await projectStore.upsertAsset(projectCard);
    await personalStore.upsertAsset(personalCard);

    const engine = createScopedQueryEngine({
      project: {
        vault: projectVault,
        engine: createQueryEngine(projectVault, projectStore),
        name: 'project',
      },
      personal: {
        vault: personalVault,
        engine: createQueryEngine(personalVault, personalStore),
        name: 'personal',
      },
      defaultScope: 'all',
    });

    const all = await engine.search({
      query: '并行 await 多请求',
      limit: 10,
      source: 'e2e',
    });
    expect(all.some((r: { vault?: string }) => r.vault === 'personal')).toBe(
      true,
    );
    expect(all.some((r: { vault?: string }) => r.vault === 'project')).toBe(
      true,
    );

    const projectOnly = await engine.search({
      query: '并行 await 多请求',
      limit: 10,
      scope: 'project',
      source: 'e2e',
    } as never);
    expect(
      projectOnly.every((r: { vault?: string }) => r.vault === 'project'),
    ).toBe(true);

    projectStore.close();
    personalStore.close();
  });

  it('pack writes a single audit log line (no child-engine duplicates)', async () => {
    const projectDir = path.join(root, 'proj', '.kmind-knowledge');
    const personalDir = path.join(root, 'personal');
    mkdirSync(path.dirname(projectDir), { recursive: true });

    const projectVault = createVault(projectDir);
    await projectVault.init();
    const personalVault = createVault(personalDir);
    await personalVault.init();

    const projectStore = new SqliteStore(projectVault.indexPath);
    await projectStore.migrate();
    const personalStore = new SqliteStore(personalVault.indexPath);
    await personalStore.migrate();

    const projectMd = new MarkdownStore(projectVault.knowledgeDir);
    const card = stubAsset({
      id: 'k-2026-12-11-002-c003',
      title: '多请求并行拉取实现',
      type: 'architecture_design',
      project: 'demo',
      body: [
        '## 实现方式',
        'Promise.all 并行 await 多请求。',
        '1. 依赖图',
        '2. 并行',
        '3. 验证',
        '',
        '## 注意事项',
        '限流。',
        '',
        '## 红线规避',
        '禁止无界扇出。',
        '',
        '## 代码锚点',
        '- `src/api/batch.ts` · `fetchBatch` · function',
      ].join('\n'),
    });
    await projectMd.write(card);
    await projectStore.upsertAsset(card);

    const engine = createScopedQueryEngine({
      project: {
        vault: projectVault,
        engine: createQueryEngine(projectVault, projectStore),
        name: 'project',
      },
      personal: {
        vault: personalVault,
        engine: createQueryEngine(personalVault, personalStore),
        name: 'personal',
      },
      defaultScope: 'all',
    });

    await engine.pack({
      query: '多请求并行',
      project: 'demo',
      source: 'e2e-audit',
    });

    const logDir = path.join(projectVault.auditDir, SEARCH_QUERY_LOG_DIRNAME);
    const files = readdirSync(logDir).filter((f) => f.endsWith('.jsonl'));
    expect(files.length).toBeGreaterThan(0);
    const lines = files
      .flatMap((f) =>
        readFileSync(path.join(logDir, f), 'utf8')
          .split('\n')
          .filter(Boolean),
      )
      .map(
        (line) =>
          JSON.parse(line) as {
            kind: string;
            source?: string;
            channels?: Record<string, number>;
            channelsByVault?: Record<string, Record<string, number>>;
            assembly?: { mode?: string };
            hits?: Array<{ role?: string }>;
          },
      );
    const packLines = lines.filter(
      (l) => l.kind === 'pack' && l.source === 'e2e-audit',
    );
    expect(packLines).toHaveLength(1);
    expect(packLines[0]?.assembly?.mode).toBe('query');
    expect(Object.keys(packLines[0]?.channels ?? {}).length).toBeGreaterThan(0);
    expect(packLines[0]?.hits?.some((h) => h.role === 'focus')).toBe(true);

    projectStore.close();
    personalStore.close();
  });

  it('enforces disclosure budget after merging cross-vault alternatives', async () => {
    const projectDir = path.join(root, 'proj', '.kmind-knowledge');
    const personalDir = path.join(root, 'personal');
    mkdirSync(path.dirname(projectDir), { recursive: true });

    const projectVault = createVault(projectDir);
    await projectVault.init();
    const personalVault = createVault(personalDir);
    await personalVault.init();

    const projectStore = new SqliteStore(projectVault.indexPath);
    await projectStore.migrate();
    const personalStore = new SqliteStore(personalVault.indexPath);
    await personalStore.migrate();
    const projectMd = new MarkdownStore(projectVault.knowledgeDir);
    const personalMd = new MarkdownStore(personalVault.knowledgeDir);

    const longBody = (label: string) =>
      `## 实现方式\n${label} ${'细节内容'.repeat(150)}\n`;
    const cards = [
      { store: projectStore, md: projectMd, vault: 'project', id: 'k-2026-12-11-010-a001', title: '预算并行场景卡片一', project: 'demo' },
      { store: projectStore, md: projectMd, vault: 'project', id: 'k-2026-12-11-010-a002', title: '预算并行场景卡片二', project: 'demo' },
      { store: personalStore, md: personalMd, vault: 'personal', id: 'k-2026-12-11-010-b001', title: '预算并行场景个人经验一', project: 'personal' },
      { store: personalStore, md: personalMd, vault: 'personal', id: 'k-2026-12-11-010-b002', title: '预算并行场景个人经验二', project: 'personal' },
    ];
    for (const c of cards) {
      const asset = stubAsset({
        id: c.id,
        title: c.title,
        type: 'best_practice',
        project: c.project,
        body: longBody(c.title),
      });
      await c.md.write(asset);
      await c.store.upsertAsset(asset);
    }

    const engine = createScopedQueryEngine({
      project: {
        vault: projectVault,
        engine: createQueryEngine(projectVault, projectStore),
        name: 'project',
      },
      personal: {
        vault: personalVault,
        engine: createQueryEngine(personalVault, personalStore),
        name: 'personal',
      },
      defaultScope: 'all',
    });

    const pack = await engine.pack({
      query: '实现方式',
      maxChars: 900,
      source: 'e2e-budget',
    });
    expect(pack.budget?.maxChars).toBe(900);
    expect(pack.budget?.truncated).toBe(true);
    expect(pack.budget?.usedChars).toBeLessThanOrEqual(900);
    expect(pack.focus).not.toBeNull();
    expect(pack.hints.some((h: string) => h.startsWith('budget_truncated:'))).toBe(
      true,
    );

    projectStore.close();
    personalStore.close();
  });
});
