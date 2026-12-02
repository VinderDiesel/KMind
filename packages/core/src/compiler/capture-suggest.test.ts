import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createJudge, WeightsSchema } from '@kmind/freshness-judge';
import { createKnowledgeAsset, resetFactoryCounters } from '@kmind/shared';
import { createVault } from '../storage/vault.js';
import { SqliteStore } from '../storage/sqlite-store.js';
import { createAssetTypeRegistry } from '../asset-types/registry.js';
import { buildCaptureSuggestions } from './capture-suggest.js';

describe('buildCaptureSuggestions', () => {
  let dir: string;
  let store: SqliteStore;

  beforeEach(async () => {
    resetFactoryCounters();
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-sug-'));
    const vault = createVault(path.join(dir, 'vault'));
    await vault.init();
    store = new SqliteStore(vault.indexPath);
    await store.migrate();
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('given project with overview when suggest without related then hub suggestion', async () => {
    await store.upsertAsset(
      createKnowledgeAsset({
        id: 'k-2026-10-30-100',
        title: '问数知识总览',
        type: 'architecture_design',
        project: 'demo',
        body: '## 导航\nhub\n## 红线规避\n- 禁止空总览\n',
      }),
    );
    const assetTypes = await createAssetTypeRegistry();
    const report = await buildCaptureSuggestions(
      {
        title: '投影策略',
        project: 'demo',
        type: 'architecture_design',
        content: 'short',
      },
      { store, assetTypes },
    );
    expect(report.version).toBe('1');
    expect(report.suggestions.some((s) => s.kind === 'related_hub')).toBe(true);
    expect(report.proposedCapture?.related).toContain('k-2026-10-30-100');
  });

  it('given outcome without verifies when suggest then link suggestion', async () => {
    await store.upsertAsset(
      createKnowledgeAsset({
        id: 'k-2026-10-30-101',
        title: 'JOIN 丢失',
        type: 'problem',
        project: 'demo',
        body: '## 症状\nx\n## 复现\n1\n## 验收\nok\n',
      }),
    );
    const report = await buildCaptureSuggestions(
      {
        title: '验证通过',
        project: 'demo',
        type: 'outcome',
        content: '## 结果\n通过\n## 证据\nlog\n',
      },
      { store },
    );
    const link = report.suggestions.find((s) => s.kind === 'link');
    expect(link?.apply.links?.[0]?.relation).toBe('verifies');
    expect(link?.apply.links?.[0]?.id).toBe('k-2026-10-30-101');
  });

  it('given architecture without anchors when suggest then anchors hint', async () => {
    const report = await buildCaptureSuggestions(
      {
        title: '事件驱动',
        project: 'solo',
        type: 'architecture_design',
        content: '## 实现方式\n只用文字没有路径\n## 注意事项\na\n## 红线规避\nb\n',
      },
      { store },
    );
    expect(report.suggestions.some((s) => s.kind === 'anchors')).toBe(true);
  });

  it('given architecture mislabeled pitfall when suggest then retype', async () => {
    const assetTypes = await createAssetTypeRegistry();
    const report = await buildCaptureSuggestions(
      {
        title: 'MCP长驻未重启踩坑',
        project: 'kmind',
        type: 'architecture_design',
        content:
          '## 现象\n调用仍走旧二进制\n## 根因\n进程长驻未重启\n## 正确做法\n改完须重启 MCP\n',
      },
      { store, assetTypes },
    );
    const typeSug = report.suggestions.find((s) => s.kind === 'type');
    expect(typeSug?.apply.type).toBe('pitfall');
    expect(report.proposedCapture?.type).toBe('pitfall');
    expect(report.proposedCapture?.scaffold).toMatch(/现象/);
    expect(report.proposedCapture?.guidance).toBeTruthy();
  });

  it('given missing type when suggest then require explicit type', async () => {
    const report = await buildCaptureSuggestions(
      {
        title: '某模块说明',
        project: 'solo',
        content: '## 实现方式\n一般描述\n## 注意事项\na\n## 红线规避\nb\n',
      },
      { store },
    );
    const typeSug = report.suggestions.find((s) => s.kind === 'type');
    expect(typeSug?.message).toMatch(/禁止默认 architecture_design|请显式/);
  });

  it('given conflict wording when suggest then freshness rule and no write', async () => {
    const existing = createKnowledgeAsset({
      id: 'k-2026-01-01-010',
      title: 'frontend stack choice react',
      project: 'demo',
      body: 'use react 18 for the web client today',
    });
    await store.upsertAsset(existing);
    const before = await store.countAssets();
    const report = await buildCaptureSuggestions(
      {
        title: 'frontend stack choice vue',
        project: 'demo',
        type: 'best_practice',
        content: 'the web client was migrated to vue and the decision changed',
      },
      { store, judge: null },
    );
    const fresh = report.suggestions.find((s) => s.kind === 'freshness');
    expect(fresh?.decidedBy).toBe('rule');
    expect(fresh?.apply.links?.[0]).toEqual({
      id: existing.id,
      relation: 'supersedes',
    });
    expect(await store.countAssets()).toBe(before);
  });

  it('given identical title when suggest then skipCapture', async () => {
    const existing = createKnowledgeAsset({
      id: 'k-2026-01-01-011',
      title: 'frontend stack choice',
      project: 'demo',
    });
    await store.upsertAsset(existing);
    const report = await buildCaptureSuggestions(
      {
        title: 'frontend stack choice',
        project: 'demo',
        type: 'best_practice',
        content: 'same decision restated with extra words',
      },
      { store, judge: null },
    );
    const dup = report.suggestions.find((s) => s.kind === 'duplicate');
    expect(dup?.apply.skipCapture).toBe(true);
    expect(dup?.apply.preferExistingId).toBe(existing.id);
  });

  it('given silent rule and fixture weights when suggest then model fills freshness', async () => {
    const existing = createKnowledgeAsset({
      id: 'k-2026-01-01-012',
      title: 'frontend stack choice react',
      project: 'demo',
      body: 'use react 18 for the web client today',
    });
    await store.upsertAsset(existing);
    const judge = createJudge(
      WeightsSchema.parse({
        version: 1,
        inputDim: 9,
        hiddenDim: 1,
        labels: ['unrelated', 'duplicate', 'supersedes'],
        w1: [0, 0, 0, 0, 0, 10, 0, 0, 0],
        b1: [0],
        w2: [0, 0, 1],
        b2: [0, 0, 0],
      }),
    );
    const report = await buildCaptureSuggestions(
      {
        title: 'frontend stack choice vue',
        project: 'demo',
        type: 'best_practice',
        content: 'use vue for the web client today',
      },
      { store, judge },
    );
    const fresh = report.suggestions.find((s) => s.kind === 'freshness');
    expect(fresh?.decidedBy).toBe('model');
    expect(fresh?.apply.links?.[0]?.relation).toBe('supersedes');
  });

  it('given rule hit and disagreeing model when suggest then rule stands', async () => {
    const existing = createKnowledgeAsset({
      id: 'k-2026-01-01-013',
      title: 'frontend stack choice react',
      project: 'demo',
      body: 'use react 18 for the web client today',
    });
    await store.upsertAsset(existing);
    const judge = {
      score: () => ({ label: 'duplicate' as const, confidence: 0.99 }),
    };
    const report = await buildCaptureSuggestions(
      {
        title: 'frontend stack choice vue',
        project: 'demo',
        type: 'best_practice',
        content: 'the web client was migrated to vue and the decision changed',
      },
      { store, judge },
    );
    const fresh = report.suggestions.filter((s) => s.kind === 'freshness');
    expect(fresh).toHaveLength(1);
    expect(fresh[0]?.decidedBy).toBe('rule');
  });
});
