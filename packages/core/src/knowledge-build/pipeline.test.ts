import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BootstrapPlan } from '@kmind/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createAssetTypeRegistry,
  createVault,
  loadBootstrapProgress,
  OntologyRegistry,
  SqliteStore,
  type Vault,
} from '../index.js';
import type { LlmClient } from '../llm/types.js';
import { runKnowledgeBuild, type KnowledgeBuildDeps } from './pipeline.js';

const ANCHOR_FILE = 'src/index.ts';

function detailContent(topic: string): string {
  const unique =
    topic.includes('错误')
      ? [
          '失败时先区分超时、连接拒绝与业务错误码，再决定是否重试。',
          '重试次数固定为 2，退避间隔按 200ms、800ms，避免把下游打满。',
          '映射表只收录本模块已知错误，未知错误原样上抛并保留 cause。',
          '验收：人为断开 provider 后，报告里能看到 retryable=true 与最后一次错误。',
        ]
      : [
          '扫描 `src/index.ts` 的导出，把 `createDemo` 与 `demoService` 记为入口证据。',
          '证据按文件路径排序，缺文件时跳过该任务而不是写空结论。',
          '收集结果写入任务报告的 evidence 字段，供后续 prompt 引用。',
          '验收：对 demo 仓库跑一轮 dig，报告里同时出现两个导出符号。',
        ];
  return [
    `「${topic}」按代码证据写步骤，失败则中止当前卡。`,
    '',
    '## 适用场景',
    `bootstrap 深挖「${topic}」且能从仓库读到 createDemo 时。`,
    '',
    '## 适用边界',
    '只覆盖 demo 入口卡；不把相邻模块实现写进同一张卡。',
    '',
    '## 实现方式',
    '',
    `入口在 \`${ANCHOR_FILE}\` 的 \`createDemo\`，本卡主题是「${topic}」。`,
    ...unique,
    '1. 读取仓库内与该主题直接相关的源码；',
    '2. 只记录能从代码核对的步骤；',
    '3. 失败时把原因写入任务报告，不静默跳过。',
    '',
    '## 注意事项',
    '',
    `- 「${topic}」不要和相邻模块的实现写进同一张卡。`,
    '- 证据为空时应跳过该任务，而不是生成空泛结论。',
    '',
    '## 红线规避',
    '',
    '- 禁止把密钥写进配置文件；只允许从环境变量读取。',
    '- 禁止绕过质量闸门直接落盘。',
    '',
    '## 代码锚点',
    '',
    `- \`${ANCHOR_FILE}\` · createDemo`,
    '',
    `补充：${topic} 的步骤按上面顺序执行，任一步失败都中止当前卡片。`,
    '输出必须带 project 字段，避免跨项目污染。',
    `复盘时用本卡核对「${topic}」是否仍与 \`createDemo\` 的当前实现一致；`,
    '若符号改名，先更新代码锚点再重新 capture，不要另写一张只改标题的同文卡。',
    '质量闸会检查正文长度、锚点和红线；缺一项就跳过该卡并在报告里留下 reasons。',
  ].join('\n');
}

function card(topic: string, overrides: Record<string, unknown> = {}) {
  return {
    title: topic,
    type: 'architecture_design',
    content: detailContent(topic),
    anchors: [{ file: ANCHOR_FILE, symbol: 'createDemo' }],
    confidence: 0.9,
    ...overrides,
  };
}

function plan(): BootstrapPlan {
  return {
    version: '1',
    project: 'demo',
    repoRoot: '/tmp/demo',
    groups: [
      {
        label: 'src',
        priority: 10,
        tasks: [
          {
            id: 'dig-src',
            titleHint: 'src 入口',
            candidateType: 'architecture_design',
            paths: ['src'],
            suggestedAnchors: [],
            status: 'todo',
          },
        ],
      },
    ],
    excluded: [],
    stats: {
      modulesScanned: 1,
      modulesSelected: 1,
      modulesExcluded: 0,
      groupCount: 1,
      taskCount: 1,
      tasksAlreadyDone: 0,
    },
    generatedAt: '2026-11-19T00:00:00.000Z',
  };
}

function fakeLlm(payload: unknown): LlmClient {
  return {
    provider: 'ollama',
    model: 'fake-model',
    baseUrl: 'http://fake',
    chat: async () => JSON.stringify(payload),
  };
}

describe('runKnowledgeBuild', () => {
  let dir: string;
  let vault: Vault;
  let store: SqliteStore;
  let deps: KnowledgeBuildDeps;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-build-'));
    await fs.mkdir(path.join(dir, 'src'), { recursive: true });
    await fs.writeFile(
      path.join(dir, 'src/index.ts'),
      [
        'export function createDemo(): string {',
        "  return 'demo';",
        '}',
        'export const demoService = createDemo();',
      ].join('\n'),
      'utf8',
    );

    vault = createVault(path.join(dir, '.kmind-knowledge'));
    await vault.init();
    store = new SqliteStore(vault.indexPath);
    await store.migrate();
    const registry = new OntologyRegistry();
    const assetTypes = await createAssetTypeRegistry(vault.assetTypesDir);
    deps = { vault, store, registry, assetTypes };
  });

  afterEach(async () => {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('given two valid cards when build then captures both, marks progress and creates hub', async () => {
    const events: string[] = [];
    const report = await runKnowledgeBuild(deps, {
      project: 'demo',
      repoRoot: dir,
      plan: plan(),
      llm: fakeLlm({ cards: [card('入口模块证据收集'), card('错误映射与重试策略')] }),
      llmConfig: { maxInputChars: 24_000 },
      onProgress: (event) => events.push(event.type),
    });

    expect(report.stats.cardsCaptured).toBe(2);
    expect(report.stats.tasksCaptured).toBe(1);
    expect(report.assetIds).toHaveLength(2);
    expect(report.hub?.created).toBe(true);
    expect(report.hub?.title).toBe('demo 项目知识总览');
    expect(events).toContain('hub');

    const assets = await store.queryAssets({ project: 'demo', limit: 100 });
    expect(assets.map((asset) => asset.title)).toEqual(
      expect.arrayContaining(['入口模块证据收集', '错误映射与重试策略', 'demo 项目知识总览']),
    );
    const hub = assets.find((asset) => asset.title === 'demo 项目知识总览');
    expect(hub?.related).toHaveLength(2);

    // Without bootstrap.autoReview defined, captured cards stay draft + stamped.
    const details = assets.filter((a) => a.title !== 'demo 项目知识总览');
    for (const asset of details) {
      expect(asset.status).toBe('draft');
      expect(asset.metadata?.autoSource).toBe('bootstrap');
      expect(asset.metadata?.bootstrapTaskId).toBe('dig-src');
      expect(
        (asset.metadata?.autoReview as { passed?: boolean } | undefined)?.passed,
      ).toBe(false);
    }

    const progress = await loadBootstrapProgress(vault, 'demo');
    expect(progress?.tasks.some((t) => t.id === 'dig-src' && t.status === 'done')).toBe(
      true,
    );
  });

  it('given defined bootstrap autoReview when build then promotes searchable cards', async () => {
    const config = await vault.getConfig();
    config.bootstrap = {
      ...config.bootstrap,
      autoReview: {
        ...config.bootstrap.autoReview,
        enabled: true,
        definedAt: '2026-12-11T00:00:00.000Z',
        rubric: '只收有锚点的模块设计',
        minConfidence: 0.7,
        requireQualityGate: false,
        allowRuleFallback: false,
        llmReview: false,
        promoteTo: 'reviewed',
      },
    };
    await vault.saveConfig(config);

    const report = await runKnowledgeBuild(deps, {
      project: 'demo',
      repoRoot: dir,
      plan: plan(),
      llm: fakeLlm({ cards: [card('入口模块证据收集')] }),
      llmConfig: { maxInputChars: 24_000 },
    });

    expect(report.stats.cardsCaptured).toBe(1);
    const asset = await store.getAsset(report.assetIds[0]!);
    expect(asset?.status).toBe('reviewed');
    expect(asset?.metadata?.bootstrapTaskId).toBe('dig-src');
    expect(
      (asset?.metadata?.autoReview as { passed?: boolean } | undefined)?.passed,
    ).toBe(true);
  });

  it('given dry run when build then captures nothing and writes no markdown', async () => {
    const report = await runKnowledgeBuild(deps, {
      project: 'demo',
      repoRoot: dir,
      plan: plan(),
      llm: fakeLlm({ cards: [card('入口模块证据收集')] }),
      llmConfig: { maxInputChars: 24_000 },
      dryRun: true,
    });

    expect(report.dryRun).toBe(true);
    expect(report.stats.cardsCaptured).toBe(0);
    expect(report.tasks[0]?.status).toBe('dry_run');
    expect(report.hub).toBeNull();

    const files = await fs.readdir(vault.knowledgeDir);
    expect(files.filter((file) => file.endsWith('.md'))).toEqual([]);
  });

  it('given low-confidence card when build then skips it without capturing', async () => {
    const report = await runKnowledgeBuild(deps, {
      project: 'demo',
      repoRoot: dir,
      plan: plan(),
      llm: fakeLlm({
        cards: [card('低置信卡片主题', { confidence: 0.1 })],
      }),
      llmConfig: { maxInputChars: 24_000 },
      minConfidence: 0.55,
    });

    expect(report.stats.cardsCaptured).toBe(0);
    expect(report.tasks[0]?.cards[0]?.status).toBe('skipped');
    expect(report.tasks[0]?.cards[0]?.reasons?.[0]).toContain('low_confidence');
  });

  it('given shallow card when build then quality gate rejects and reports reasons', async () => {
    const report = await runKnowledgeBuild(deps, {
      project: 'demo',
      repoRoot: dir,
      plan: plan(),
      llm: fakeLlm({ cards: [card('内容过短卡片', { content: '这是一段没有实现细节的描述。'.repeat(20) })] }),
      llmConfig: { maxInputChars: 24_000 },
      repair: false,
    });

    expect(report.stats.cardsCaptured).toBe(0);
    expect(report.stats.cardsRejected).toBe(1);
    expect(report.tasks[0]?.status).toBe('failed');
    expect(report.tasks[0]?.cards[0]?.status).toBe('quality_rejected');
    expect(report.tasks[0]?.cards[0]?.reasons?.length).toBeGreaterThan(0);
  });

  it('given duplicate title against existing asset when build then skips card', async () => {
    // First run captures a card.
    await runKnowledgeBuild(deps, {
      project: 'demo',
      repoRoot: dir,
      plan: plan(),
      llm: fakeLlm({ cards: [card('入口模块证据收集')] }),
      llmConfig: { maxInputChars: 24_000 },
    });

    const second = await runKnowledgeBuild(deps, {
      project: 'demo',
      repoRoot: dir,
      plan: plan(),
      llm: fakeLlm({ cards: [card('入口模块证据收集')] }),
      llmConfig: { maxInputChars: 24_000 },
      force: true,
    });

    const duplicate = second.tasks[0]?.cards.find(
      (row) => row.reasons?.[0] === 'duplicate_title',
    );
    expect(duplicate).toBeDefined();
  });
});
