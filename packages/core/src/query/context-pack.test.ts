import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createKnowledgeAsset, resetFactoryCounters } from '@kmind/shared';
import { createVault } from '../storage/vault.js';
import { SqliteStore } from '../storage/sqlite-store.js';
import { buildContextPack } from './context-pack.js';

describe('buildContextPack', () => {
  let dir: string;
  let store: SqliteStore;

  beforeEach(async () => {
    resetFactoryCounters();
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-pack-'));
    const vault = createVault(path.join(dir, 'vault'));
    await vault.init();
    store = new SqliteStore(vault.indexPath);
    await store.migrate();
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('given neither id nor query when pack then hints require input', async () => {
    const pack = await buildContextPack(store, {});
    expect(pack.focus).toBeNull();
    expect(pack.hints[0]).toMatch(/id or query/i);
  });

  it('given focus card listed in tree row when pack then featureTreeDigest attached', async () => {
    const asset = createKnowledgeAsset({
      id: 'k-2026-11-20-008',
      title: 'Tree card',
      type: 'best_practice',
      body: '结论：目录页。\n\n## 实现方式\ny\n',
    });
    await store.upsertAsset(asset);
    const treePath = path.join(dir, 'FEATURE_TREE.md');
    const { writeFileSync } = await import('node:fs');
    writeFileSync(
      treePath,
      `# t\n\n| 查询/上下文 | [dig-z](u) | done | ${asset.id} |\n`,
      'utf8',
    );
    const pack = await buildContextPack(store, {
      id: asset.id,
      featureTreePath: treePath,
    });
    expect(pack.featureTreeDigest).toContain(asset.id);
    expect(pack.featureTreeDigest!.length).toBeLessThanOrEqual(500);
  });

  it('given same card twice when pack then fingerprint stable', async () => {
    const asset = createKnowledgeAsset({
      id: 'k-2026-11-20-007',
      title: 'FP card',
      type: 'best_practice',
      body: '结论：一跳去重。\n\n## 实现方式\ndetail detail detail\n',
    });
    await store.upsertAsset(asset);
    const a = await buildContextPack(store, { id: asset.id });
    const b = await buildContextPack(store, { id: asset.id });
    expect(a.focus).not.toBeNull();
    expect(a.fingerprint).toBeDefined();
    expect(b.fingerprint).toBe(a.fingerprint);
  });

  it('given empty hand when pack then no fingerprint', async () => {
    const pack = await buildContextPack(store, { query: 'zzz-不存在' });
    expect(pack.focus).toBeNull();
    expect(pack.fingerprint).toBeUndefined();
  });

  it('given missing id when pack then not found', async () => {
    const pack = await buildContextPack(store, { id: 'k-2099-01-01-001' });
    expect(pack.focus).toBeNull();
    expect(pack.hints.some((h) => /not found/i.test(h))).toBe(true);
  });

  it('given no query hits when pack then empty hand carries nextActions', async () => {
    const pack = await buildContextPack(store, {
      query: '并发 请求 串行 await 优化',
    });
    expect(pack.focus).toBeNull();
    const kinds = (pack.nextActions ?? []).map((a) => a.kind);
    expect(kinds).toContain('broaden');
    expect(kinds).toContain('capture_opportunity');
    expect(kinds).not.toContain('scope_personal');
  });

  it('given project scope miss when pack then suggests personal vault', async () => {
    const pack = await buildContextPack(store, {
      query: '限流 重试',
      project: 'kmind',
    });
    const kinds = (pack.nextActions ?? []).map((a) => a.kind);
    expect(kinds).toContain('scope_personal');
  });

  it('given feature tree row matching query when miss then gap action names it', async () => {
    const treePath = path.join(dir, 'FEATURE_TREE.md');
    const { writeFileSync } = await import('node:fs');
    writeFileSync(
      treePath,
      '# Feature tree\n\n- 上下文预算 pack 分层披露 — todo\n',
      'utf8',
    );
    const pack = await buildContextPack(store, {
      query: '预算 分层 披露',
      featureTreePath: treePath,
    });
    const gap = (pack.nextActions ?? []).find(
      (a) => a.kind === 'feature_tree_gap',
    );
    expect(gap).toBeDefined();
    expect(gap!.detail).toContain('pack 分层披露');
  });

  it('given feature tree file absent when miss then no gap action but still rescue', async () => {
    const pack = await buildContextPack(store, {
      query: '完全不存在的场景词甲乙丙',
      featureTreePath: path.join(dir, 'nope', 'FEATURE_TREE.md'),
    });
    const kinds = (pack.nextActions ?? []).map((a) => a.kind);
    expect(kinds).not.toContain('feature_tree_gap');
    expect(kinds).toContain('capture_opportunity');
  });

  it('given focus with neighbor and anchors when pack then assembles structured pack', async () => {
    const neighbor = createKnowledgeAsset({
      id: 'k-2026-10-30-002',
      title: 'Neighbor practice',
      type: 'best_practice',
      body: '## 实现方式\nneighbor detail with enough text for excerpt\n',
    });
    await store.upsertAsset(neighbor);

    const focus = createKnowledgeAsset({
      id: 'k-2026-10-30-001',
      title: 'Focus architecture',
      type: 'architecture_design',
      related: ['k-2026-10-30-002'],
      body: [
        '## 实现方式',
        'Use createPipeline in packages/core/src/compiler/pipeline.ts',
        '## 代码锚点',
        '- `packages/core/src/compiler/pipeline.ts` · `createPipeline`',
        '## 注意事项',
        '- gate sessions',
        '## 红线规避',
        '- 禁止 auto promote sessions',
      ].join('\n'),
    });
    await store.upsertAsset(focus);

    const pack = await buildContextPack(store, { id: focus.id, depth: 1 });
    expect(pack.version).toBe('1');
    expect(pack.focus?.id).toBe(focus.id);
    expect(pack.focus?.bodyExcerpt.length).toBeGreaterThan(20);
    expect(pack.codeAnchors.length).toBeGreaterThan(0);
    expect(pack.neighborhood?.nodes.some((n) => n.id === neighbor.id)).toBe(
      true,
    );
    expect(pack.related.some((r) => r.id === neighbor.id)).toBe(true);
  });

  it('given problem focus when pack then includes problemStatus', async () => {
    const problem = createKnowledgeAsset({
      id: 'k-2026-10-30-010',
      title: 'Open join path',
      type: 'problem',
      body: '## 症状\nNO_JOIN_PATH\n## 复现\n1. run ask\n## 验收\npath exists\n',
    });
    await store.upsertAsset(problem);
    const pack = await buildContextPack(store, { id: problem.id });
    expect(pack.problemStatus?.status).toBe('open');
    expect(pack.hints.some((h) => /open/i.test(h))).toBe(true);
  });

  it('given focus citing deprecated or superseded card when pack then cites_stale hints', async () => {
    const stale = createKnowledgeAsset({
      id: 'k-2026-10-30-020',
      title: 'Deprecated card',
      type: 'best_practice',
    });
    await store.upsertAsset({ ...stale, status: 'deprecated' });
    const oldCard = createKnowledgeAsset({
      id: 'k-2026-10-30-021',
      title: 'Old conclusion',
      type: 'best_practice',
    });
    const newCard = createKnowledgeAsset({
      id: 'k-2026-10-30-022',
      title: 'New conclusion',
      type: 'best_practice',
      links: [{ id: oldCard.id, relation: 'supersedes' }],
    });
    await store.upsertAsset(oldCard);
    await store.upsertAsset(newCard);
    const focus = createKnowledgeAsset({
      id: 'k-2026-10-30-023',
      title: 'Focus citing stale',
      type: 'best_practice',
      related: [stale.id],
      links: [{ id: oldCard.id, relation: 'derives_from' }],
    });
    await store.upsertAsset(focus);

    const pack = await buildContextPack(store, { id: focus.id });
    expect(pack.hints).toContain(`cites_stale:${stale.id}`);
    expect(pack.hints).toContain(`cites_stale:${oldCard.id}`);
  });

  it('given detail=brief when pack then omits body and neighborhood and gives nextQueries', async () => {
    const neighbor = createKnowledgeAsset({
      id: 'k-2026-10-31-001',
      title: 'Neighbor practice',
      type: 'best_practice',
      body: '## 实现方式\nneighbor detail with enough text\n',
    });
    await store.upsertAsset(neighbor);
    const focus = createKnowledgeAsset({
      id: 'k-2026-10-31-002',
      title: 'Concept card',
      type: 'concept',
      related: [neighbor.id],
      body: '## 定义\n订单完成指支付成功且全部子单签收。\n',
    });
    await store.upsertAsset({
      ...focus,
      metadata: {
        applicability: {
          condition: '仅拆单场景',
          paths: ['packages/order/**'],
        },
      },
    });

    const pack = await buildContextPack(store, {
      id: focus.id,
      detail: 'brief',
    });
    expect(pack.detail).toBe('brief');
    expect(pack.focus?.bodyExcerpt).toBe('');
    expect(pack.focus?.summary).toContain('订单完成指支付成功');
    expect(pack.focus?.applicability?.condition).toBe('仅拆单场景');
    expect(pack.neighborhood).toBeNull();
    expect(pack.hints).toContain('detail_brief_omitted_neighborhood');
    expect(pack.nextQueries?.[0]).toBe(
      `kmind pack --id ${focus.id} --detail full`,
    );
    expect(pack.focus?.scenario).toContain('订单完成');
    expect(pack.anchorImpact).toEqual([]);
    expect(pack.related.every((r) => r.bodyExcerpt === '')).toBe(true);
  });

  it('given detail=standard when pack then keeps neighborhood and body excerpt', async () => {
    const neighbor = createKnowledgeAsset({
      id: 'k-2026-10-31-010',
      title: 'Neighbor',
      type: 'best_practice',
    });
    await store.upsertAsset(neighbor);
    const focus = createKnowledgeAsset({
      id: 'k-2026-10-31-011',
      title: 'Focus',
      type: 'best_practice',
      related: [neighbor.id],
      body: '## 实现方式\nstandard body with enough detail\n',
    });
    await store.upsertAsset(focus);
    const pack = await buildContextPack(store, {
      id: focus.id,
      detail: 'standard',
    });
    expect(pack.detail).toBe('standard');
    expect(pack.focus?.bodyExcerpt.length).toBeGreaterThan(10);
    expect(pack.focus?.bodyExcerpt).toContain('## 实现方式');
    expect(pack.neighborhood?.nodes.length).toBeGreaterThan(0);
    expect(pack.nextQueries).toBeUndefined();
    expect(pack.hints).not.toContain('detail_brief_omitted_neighborhood');
  });

  it('given detail=full when body is long then keeps up to 8000 chars and related summary', async () => {
    const neighbor = createKnowledgeAsset({
      id: 'k-2026-10-31-020',
      title: 'Neighbor full',
      type: 'best_practice',
      body: '## 实现方式\nrelated body\n',
    });
    await store.upsertAsset(neighbor);
    const longBody = `## 实现方式\n${'细节内容'.repeat(1500)}\n`;
    const focus = createKnowledgeAsset({
      id: 'k-2026-10-31-021',
      title: 'Long focus',
      type: 'best_practice',
      related: [neighbor.id],
      body: longBody,
    });
    await store.upsertAsset(focus);
    const pack = await buildContextPack(store, {
      id: focus.id,
      detail: 'full',
    });
    expect(pack.detail).toBe('full');
    expect((pack.focus?.bodyExcerpt ?? '').length).toBeGreaterThan(5000);
    expect(pack.focus?.bodyExcerpt.endsWith('…')).toBe(false);
    expect(pack.related[0]?.summary).toBeTruthy();
  });

  it('given many related cards and tight maxChars when pack then trims sections with budget hints', async () => {
    const relatedIds: string[] = [];
    for (let i = 0; i < 10; i++) {
      const rid = `k-2026-11-01-1${String(i).padStart(2, '0')}`;
      await store.upsertAsset(
        createKnowledgeAsset({
          id: rid,
          title: `Related card ${i}`,
          type: 'best_practice',
          body: `## 实现方式\n${'相关内容'.repeat(120)}\n`,
        }),
      );
      relatedIds.push(rid);
    }
    const focus = createKnowledgeAsset({
      id: 'k-2026-11-01-001',
      title: 'Focus with many related',
      type: 'best_practice',
      related: relatedIds,
      body: `## 实现方式\n${'重点内容'.repeat(200)}\n`,
    });
    await store.upsertAsset(focus);

    const pack = await buildContextPack(store, {
      id: focus.id,
      maxChars: 1500,
    });
    expect(pack.budget?.maxChars).toBe(1500);
    expect(pack.budget?.truncated).toBe(true);
    expect(pack.budget?.usedChars).toBeLessThanOrEqual(1500);
    expect(pack.budget?.truncatedSections).toContain('related');
    expect(pack.hints.some((h) => h.startsWith('budget_truncated:'))).toBe(true);
    expect(pack.hints).toContain('budget_stop:budget_exhausted');
    expect(pack.nextQueries?.some((q) => q.includes('--max-chars'))).toBe(true);
    expect(pack.nextQueries?.some((q) => q.includes('--detail full'))).toBe(true);
  });

  it('given maxChars=200 when pack then focus_over_budget keeps focus minimal', async () => {
    const focus = createKnowledgeAsset({
      id: 'k-2026-11-01-201',
      title: 'Long focus',
      type: 'best_practice',
      body: `## 实现方式\n${'很长'.repeat(400)}\n`,
    });
    await store.upsertAsset(focus);
    const pack = await buildContextPack(store, {
      id: focus.id,
      maxChars: 200,
    });
    expect(pack.budget?.stopReason).toBe('focus_over_budget');
    expect(pack.focus?.id).toBe(focus.id);
    expect((pack.focus?.bodyExcerpt ?? '').length).toBeLessThan(50);
    expect(pack.hints).toContain('budget_truncated:focus');
  });

  it('given normal small pack when build then budget reports within_budget', async () => {
    const focus = createKnowledgeAsset({
      id: 'k-2026-11-01-301',
      title: 'Small focus',
      type: 'best_practice',
      body: '## 实现方式\nshort\n',
    });
    await store.upsertAsset(focus);
    const pack = await buildContextPack(store, { id: focus.id });
    expect(pack.budget?.truncated).toBe(false);
    expect(pack.budget?.stopReason).toBe('within_budget');
    expect(pack.budget?.maxChars).toBe(12000);
  });
});
