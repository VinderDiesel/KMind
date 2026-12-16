import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EvalSuiteSchema,
  createKnowledgeAsset,
  resetFactoryCounters,
  type EvalSuite,
} from '@kmind/shared';
import type { SqliteStore } from '../../packages/core/src/index.js';

export const EVAL_OLD_AT = '2026-09-01T12:00:00.000Z';
export const EVAL_NEW_AT = '2026-10-15T12:00:00.000Z';

/**
 * Seed a deterministic eval vault: 3 pre-cutoff cards + 1 post-cutoff card
 * (fixed ids and timestamps so frozen/current views diverge predictably).
 */
export async function seedEvalVault(store: SqliteStore): Promise<void> {
  resetFactoryCounters();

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
  await setTimestamp(store, 'k-2026-09-01-001', EVAL_OLD_AT);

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
  await setTimestamp(store, 'k-2026-09-01-002', EVAL_OLD_AT);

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
  await setTimestamp(store, 'k-2026-09-01-003', EVAL_OLD_AT);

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
  await setTimestamp(store, 'k-2026-10-15-004', EVAL_NEW_AT);
}

async function setTimestamp(
  store: SqliteStore,
  id: string,
  timestamp: string,
): Promise<void> {
  const asset = await store.getAsset(id);
  if (!asset) return;
  asset.timestamp = timestamp;
  await store.upsertAsset(asset);
}

/** Load the static basic eval suite from `tests/eval/fixtures/basic.suite.json`. */
export function loadBasicSuite(): EvalSuite {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const suitePath = path.join(here, 'fixtures', 'basic.suite.json');
  const raw = JSON.parse(readFileSync(suitePath, 'utf8')) as unknown;
  return EvalSuiteSchema.parse(raw);
}

/** Absolute path to the static suite file (for CLI invocations). */
export function basicSuitePath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.join(here, 'fixtures', 'basic.suite.json');
}
