import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createKnowledgeAsset,
  resetFactoryCounters,
  type EvalSuite,
} from '@kmind/shared';
import { createVault } from '../storage/vault.js';
import { SqliteStore } from '../storage/sqlite-store.js';
import { runEvalSuite } from './runner.js';

const AS_OF = '2026-10-01T00:00:00.000Z';
const OLD_AT = '2026-09-01T12:00:00.000Z';
const NEW_AT = '2026-10-15T12:00:00.000Z';

describe('runEvalSuite', () => {
  let dir: string;
  let store: SqliteStore;

  beforeEach(async () => {
    resetFactoryCounters();
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-eval-'));
    const vault = createVault(path.join(dir, 'vault'));
    await vault.init();
    store = new SqliteStore(vault.indexPath);
    await store.migrate();

    await store.upsertAsset(
      createKnowledgeAsset({
        id: 'k-2026-09-01-001',
        title: 'pack 组装与披露预算 buildContextPack',
        type: 'architecture_design',
        project: 'kmind',
        body: [
          '## 实现方式',
          'pack 组装在 packages/core/src/query/context-pack.ts 实现，核心入口 buildContextPack。',
          '预算裁剪顺序固定，focus 永不丢弃；超出预算时返回 budget 字段。',
          '## 注意事项',
          '- 预算只读裁剪，不改写知识卡。',
          '## 红线规避',
          '- 禁止丢弃 focus。',
          '## 代码锚点',
          '- `packages/core/src/query/context-pack.ts` · `buildContextPack`',
        ].join('\n'),
      }),
    );
    const arch = await store.getAsset('k-2026-09-01-001');
    if (arch) {
      arch.timestamp = OLD_AT;
      await store.upsertAsset(arch);
    }
    await store.upsertAsset(
      createKnowledgeAsset({
        id: 'k-2026-09-01-002',
        title: '披露预算 口径说明',
        type: 'concept',
        project: 'kmind',
        body: [
          '## 披露预算',
          '披露预算用于约束 pack 总字符数，默认 standard 12000，brief 4000，full 48000。',
          '## 易混淆对象',
          '- 预算与局部上限不同：局部上限是单段体量，预算是总字符。',
          '## 状态与作用域',
          '- 仅影响 pack 输出，不修改库内数据。',
        ].join('\n'),
      }),
    );
    const concept = await store.getAsset('k-2026-09-01-002');
    if (concept) {
      concept.timestamp = OLD_AT;
      await store.upsertAsset(concept);
    }
    await store.upsertAsset(
      createKnowledgeAsset({
        id: 'k-2026-09-01-003',
        title: '预算裁剪 踩坑记录',
        type: 'pitfall',
        project: 'kmind',
        related: ['k-2026-09-01-001'],
        body: [
          '## 预算裁剪',
          '预算裁剪踩坑：裁剪顺序必须固定，focus 永不丢弃。',
          '## 适用场景',
          '- 需要控制 pack 输出长度时。',
          '## 适用边界',
          '- 仅适用于输出裁剪，不改写知识卡。',
          '## 正确做法',
          '- 按固定优先级裁剪并记录 truncatedSections。',
        ].join('\n'),
      }),
    );
    const pitfall = await store.getAsset('k-2026-09-01-003');
    if (pitfall) {
      pitfall.timestamp = OLD_AT;
      await store.upsertAsset(pitfall);
    }
    await store.upsertAsset(
      createKnowledgeAsset({
        id: 'k-2026-10-15-004',
        title: '增量吸收 最佳实践',
        type: 'best_practice',
        project: 'kmind',
        related: ['k-2026-09-01-001'],
        body: [
          '## 增量吸收',
          '增量吸收只编译新增 raw 文件，避免全量重编译。',
          '## 实现方式',
          '- 使用 watermark 跟踪已处理会话。',
          '## 适用场景',
          '- 大库增量更新时。',
          '## 适用边界',
          '- 不适用于 raw 被外部改写的情况。',
        ].join('\n'),
      }),
    );
    const fresh = await store.getAsset('k-2026-10-15-004');
    if (fresh) {
      fresh.timestamp = NEW_AT;
      await store.upsertAsset(fresh);
    }
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function suite(): EvalSuite {
    return {
      version: '1',
      name: 'basic',
      cases: [
        {
          id: 'arch',
          query: 'buildContextPack',
          asOf: AS_OF,
          project: 'kmind',
          expectedFocusIds: ['k-2026-09-01-001'],
          relevantIds: [],
          expectedFacets: [],
          expectedAnchors: [
            'packages/core/src/query/context-pack.ts#buildContextPack',
          ],
          tags: ['arch'],
        },
        {
          id: 'semantic',
          query: '披露预算',
          asOf: AS_OF,
          project: 'kmind',
          expectedFocusIds: ['k-2026-09-01-002'],
          relevantIds: [],
          expectedFacets: [],
          expectedAnchors: [],
          tags: ['semantic'],
        },
        {
          id: 'lesson',
          query: '预算裁剪',
          asOf: AS_OF,
          project: 'kmind',
          expectedFocusIds: ['k-2026-09-01-003'],
          relevantIds: [],
          expectedFacets: [],
          expectedAnchors: [],
          tags: ['lesson'],
        },
        {
          id: 'fresh',
          query: '增量吸收',
          asOf: AS_OF,
          project: 'kmind',
          expectedFocusIds: ['k-2026-10-15-004'],
          relevantIds: [],
          expectedFacets: [],
          expectedAnchors: [],
          tags: ['fresh'],
        },
      ],
    };
  }

  it('given suite when run then 8 summaries, zero future leak, and ablation deltas', async () => {
    const report = await runEvalSuite({
      store,
      suite: suite(),
      now: new Date('2026-11-01T00:00:00.000Z'),
      workDir: dir,
    });
    expect(report.summaries).toHaveLength(8);
    expect(report.results).toHaveLength(32);

    const frozen = report.results.filter((r) => r.view === 'frozen');
    expect(frozen.every((r) => r.futureLeak === false)).toBe(true);
    for (const s of report.summaries.filter((x) => x.view === 'frozen')) {
      expect(s.futureLeakCount).toBe(0);
    }

    const fullCurrent = report.summaries.find(
      (s) => s.view === 'current' && s.ablation === 'full',
    )!;
    expect(fullCurrent.focusHitRate).toBe(1);
    expect(fullCurrent.anchorHitRate).toBe(1);

    // current sees the post-cutoff card; frozen cannot.
    const freshCurrent = report.results.find(
      (r) =>
        r.caseId === 'fresh' &&
        r.view === 'current' &&
        r.ablation === 'full',
    )!;
    expect(freshCurrent.focusHit).toBe(true);
    const freshFrozen = report.results.find(
      (r) =>
        r.caseId === 'fresh' &&
        r.view === 'frozen' &&
        r.ablation === 'full',
    )!;
    expect(freshFrozen.focusHit).toBe(false);

    const noLessonsCurrent = report.summaries.find(
      (s) => s.view === 'current' && s.ablation === 'no_lessons',
    )!;
    expect(noLessonsCurrent.focusHitRate).toBeLessThan(fullCurrent.focusHitRate);

    const noSemanticsCurrent = report.summaries.find(
      (s) => s.view === 'current' && s.ablation === 'no_semantics',
    )!;
    expect(noSemanticsCurrent.focusHitRate).toBeLessThan(
      fullCurrent.focusHitRate,
    );

    const noAnchorsCurrent = report.summaries.find(
      (s) => s.view === 'current' && s.ablation === 'no_anchors',
    )!;
    expect(noAnchorsCurrent.anchorHitRate).toBeLessThan(
      fullCurrent.anchorHitRate,
    );
    const archNoAnchors = report.results.find(
      (r) =>
        r.caseId === 'arch' &&
        r.view === 'current' &&
        r.ablation === 'no_anchors',
    )!;
    expect(archNoAnchors.anchorHit).toBe(false);
  });
});
