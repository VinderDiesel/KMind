import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createVault,
  SqliteStore,
  OntologyRegistry,
  OntologyEvolver,
  createAssetTypeRegistry,
} from '@kmind/core';
import type { AppContext } from '../context.js';
import type { LlmPrompter } from './llm-interactive.js';
import type { SelectChoice } from '../prompt/interactive.js';
import { DEFAULT_AUTO_REVIEW_RUBRIC } from '@kmind/shared';
import {
  cmdBootstrapWizard,
  suggestProjectName,
} from './bootstrap-wizard.js';

function scripted(answers: {
  confirm?: boolean[];
  text?: Array<string | null>;
  select?: Array<unknown>;
}): LlmPrompter {
  const confirm = [...(answers.confirm ?? [])];
  const text = [...(answers.text ?? [])];
  const select = [...(answers.select ?? [])];
  return {
    async confirm() {
      return confirm.shift() ?? false;
    },
    async text(_message, options) {
      if (text.length === 0) return null;
      const next = text.shift()!;
      if (next === null) return null;
      // Mirror promptText: empty Enter adopts defaultValue.
      return next.trim() || options?.defaultValue || '';
    },
    async select<T>(_m: string, _c: SelectChoice<T>[]) {
      return (select.shift() as T | undefined) ?? null;
    },
  };
}

describe('bootstrap wizard', () => {
  let dir: string;
  let store: SqliteStore;
  let ctx: AppContext;
  let origWrite: typeof process.stdout.write;

  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-bootstrap-wizard-'));
    const vault = createVault(path.join(dir, '.kmind-knowledge'));
    await vault.init();
    store = new SqliteStore(vault.indexPath);
    await store.migrate();
    const registry = new OntologyRegistry();
    ctx = {
      vault,
      store,
      registry,
      evolver: new OntologyEvolver(vault.ontologyDir, registry),
      assetTypes: await createAssetTypeRegistry(vault.assetTypesDir),
      adapters: [],
      json: false,
      vaultScope: 'project',
    };
    origWrite = process.stdout.write.bind(process.stdout);
  });

  afterEach(() => {
    process.stdout.write = origWrite;
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function captureOutput(
    run: () => Promise<unknown>,
  ): Promise<{ out: string; result: unknown }> {
    const chunks: Buffer[] = [];
    process.stdout.write = ((chunk: string | Uint8Array) => {
      chunks.push(Buffer.from(chunk));
      return true;
    }) as typeof process.stdout.write;
    try {
      const result = await run();
      return { out: Buffer.concat(chunks).toString('utf8'), result };
    } finally {
      process.stdout.write = origWrite;
    }
  }

  it('given --json when wizard then skips', async () => {
    ctx.json = true;
    const result = await cmdBootstrapWizard(ctx, {
      project: 'demo',
      skipWrite: true,
    });
    expect(result.ran).toBe(false);
    expect(result.skippedReason).toBe('no-wizard');
  });

  it('given skip llm and autoReview when wizard then leaves promotion off', async () => {
    const result = await cmdBootstrapWizard(ctx, {
      project: 'demo',
      repo: dir,
      skipWrite: true,
      prompter: scripted({
        // repo; confirm: llm?, autoReview?
        confirm: [false, false],
        text: [dir],
      }),
    });
    expect(result.ran).toBe(true);
    expect(result.configured.llm).toBe(false);
    expect(result.configured.autoReview).toBe(false);
    const config = await ctx.vault.getConfig();
    expect(config.bootstrap.autoReview.enabled).toBe(false);
    expect(config.bootstrap.autoReview.definedAt).toBeUndefined();
  });

  it('given autoReview answers when wizard then enables bootstrap.autoReview', async () => {
    const result = await cmdBootstrapWizard(ctx, {
      project: 'demo',
      repo: dir,
      skipWrite: true,
      prompter: scripted({
        // confirm: llm?, wantReview?, requireQuality?, llmReview?
        confirm: [false, true, true, false],
        text: [
          dir,
          '只收有代码锚点的模块设计与踩坑，拒绝空泛总览',
          '0.75',
        ],
      }),
    });
    expect(result.ran).toBe(true);
    expect(result.configured.autoReview).toBe(true);
    const config = await ctx.vault.getConfig();
    expect(config.bootstrap.autoReview.enabled).toBe(true);
    expect(config.bootstrap.autoReview.definedAt).toBeTruthy();
    expect(config.bootstrap.autoReview.minConfidence).toBe(0.75);
    expect(config.bootstrap.autoReview.llmReview).toBe(false);
    expect(config.bootstrap.autoReview.rubric).toContain('代码锚点');
  });

  it('given empty rubric enter when autoReview then adopts default standard', async () => {
    const result = await cmdBootstrapWizard(ctx, {
      project: 'demo',
      repo: dir,
      skipWrite: true,
      prompter: scripted({
        confirm: [false, true, true, true],
        text: [dir, '', '0.7'],
      }),
    });
    expect(result.ran).toBe(true);
    expect(result.configured.autoReview).toBe(true);
    const config = await ctx.vault.getConfig();
    expect(config.bootstrap.autoReview.rubric).toBe(DEFAULT_AUTO_REVIEW_RUBRIC);
    expect(config.bootstrap.autoReview.rubric).toContain('## 通过');
    expect(config.bootstrap.autoReview.rubric).toContain('## 拒绝');
  });

  it('given legacy short rubric when enter then upgrades to builtin', async () => {
    const legacy =
      '只收有代码锚点的模块设计/流程/踩坑；拒绝空泛总览、密钥、无步骤流水账';
    const config = await ctx.vault.getConfig();
    await ctx.vault.saveConfig({
      ...config,
      bootstrap: {
        ...config.bootstrap,
        autoReview: {
          ...config.bootstrap.autoReview,
          enabled: true,
          definedAt: '2026-12-11T00:00:00.000Z',
          rubric: legacy,
        },
      },
    });

    const result = await cmdBootstrapWizard(ctx, {
      project: 'demo',
      repo: dir,
      skipWrite: true,
      prompter: scripted({
        confirm: [false, true, true, true],
        text: [dir, '', '0.7'],
      }),
    });
    expect(result.configured.autoReview).toBe(true);
    const next = await ctx.vault.getConfig();
    expect(next.bootstrap.autoReview.rubric).toBe(DEFAULT_AUTO_REVIEW_RUBRIC);
    expect(next.bootstrap.autoReview.rubric).not.toBe(legacy);
  });

  it('given incomplete rubric when autoReview then stays disabled', async () => {
    const result = await cmdBootstrapWizard(ctx, {
      project: 'demo',
      repo: dir,
      skipWrite: true,
      prompter: scripted({
        confirm: [false, true],
        text: [dir, null],
      }),
    });
    expect(result.ran).toBe(true);
    expect(result.configured.autoReview).toBe(false);
    const config = await ctx.vault.getConfig();
    expect(config.bootstrap.autoReview.enabled).toBe(false);
  });

  it('given no --project when wizard then defaults project to repo basename', async () => {
    const result = await cmdBootstrapWizard(ctx, {
      repo: dir,
      skipWrite: true,
      prompter: scripted({
        // repo, project (Enter → default basename), llm?, review?
        confirm: [false, false],
        text: [dir, ''],
      }),
    });
    expect(result.ran).toBe(true);
    expect(result.project).toBe(suggestProjectName(dir));
  });

  it('given missing openai key when write chosen then blocks dig', async () => {
    const config = await ctx.vault.getConfig();
    await ctx.vault.saveConfig({
      ...config,
      llm: {
        ...config.llm,
        provider: 'openai',
        model: 'gpt-4o-mini',
        apiKeyEnv: 'OPENAI_API_KEY_MISSING_FOR_TEST',
      },
    });

    const { out, result } = await captureOutput(() =>
      cmdBootstrapWizard(ctx, {
        project: 'demo',
        repo: dir,
        env: {},
        prompter: scripted({
          confirm: [false, false],
          text: [dir],
          select: ['write'],
        }),
      }),
    );

    const wizard = result as Awaited<ReturnType<typeof cmdBootstrapWizard>>;
    expect(wizard.ran).toBe(true);
    expect(wizard.configured.wrote).toBe(false);
    expect(out).toContain('禁止写库');
    expect(out).toContain('export OPENAI_API_KEY_MISSING_FOR_TEST');
    expect(out).toContain('kmind llm test');
  });

  it('given write mode when run returns empty then does not claim success', async () => {
    const config = await ctx.vault.getConfig();
    await ctx.vault.saveConfig({
      ...config,
      llm: { ...config.llm, provider: 'ollama', model: 'fake-model' },
    });

    const { out, result } = await captureOutput(() =>
      cmdBootstrapWizard(ctx, {
        project: 'demo',
        repo: dir,
        prompter: scripted({
          confirm: [false, false],
          text: [dir, '1'],
          select: ['write'],
        }),
        runBootstrap: async () => ({
          build: {
            project: 'demo',
            repoRoot: dir,
            provider: 'openai-compatible',
            model: 'x',
            dryRun: false,
            tasks: [
              {
                taskId: 'dig-a',
                groupLabel: 'a',
                paths: ['a'],
                status: 'failed',
                cards: [],
                error: 'llm_failed: LLM 返回空内容',
              },
            ],
            stats: {
              tasksConsidered: 1,
              tasksCaptured: 0,
              tasksSkipped: 0,
              tasksFailed: 1,
              cardsCaptured: 0,
              cardsRejected: 0,
            },
            hub: null,
            assetIds: [],
            durationMs: 10,
          },
          wrote: true,
          writeOutcome: 'empty',
          note: '写库未写入任何卡片：llm_failed: LLM 返回空内容。',
        }),
      }),
    );

    const wizard = result as Awaited<ReturnType<typeof cmdBootstrapWizard>>;
    expect(wizard.configured.wrote).toBe(false);
    expect(out).toContain('写库未写入任何卡片');
    expect(out).not.toContain('写库完成');
    expect(out).not.toContain('已进入默认检索');
  });

  it('given write mode when run captures cards then claims write success', async () => {
    const config = await ctx.vault.getConfig();
    await ctx.vault.saveConfig({
      ...config,
      llm: { ...config.llm, provider: 'ollama', model: 'fake-model' },
    });

    const { out, result } = await captureOutput(() =>
      cmdBootstrapWizard(ctx, {
        project: 'demo',
        repo: dir,
        prompter: scripted({
          // llm?, wantReview?, quality?, llmReview?
          confirm: [false, true, true, true],
          // repo, rubric, minConf, maxTasks
          text: [dir, '', '0.7', '5'],
          select: ['write'],
        }),
        runBootstrap: async () => ({
          build: {
            project: 'demo',
            repoRoot: dir,
            provider: 'ollama',
            model: 'x',
            dryRun: false,
            tasks: [],
            stats: {
              tasksConsidered: 1,
              tasksCaptured: 1,
              tasksSkipped: 0,
              tasksFailed: 0,
              cardsCaptured: 2,
              cardsRejected: 0,
            },
            hub: null,
            assetIds: ['k-1', 'k-2'],
            durationMs: 10,
          },
          wrote: true,
          writeOutcome: 'written',
          note: 'ADR-005: 已写入的卡片均通过 capture 质量闸门',
        }),
      }),
    );

    const wizard = result as Awaited<ReturnType<typeof cmdBootstrapWizard>>;
    expect(wizard.configured.wrote).toBe(true);
    expect(wizard.configured.autoReview).toBe(true);
    expect(out).toContain('写库完成');
    expect(out).toContain('已进入默认检索');
  });

  it('given compatible without key when write declined then skips dig', async () => {
    const config = await ctx.vault.getConfig();
    await ctx.vault.saveConfig({
      ...config,
      llm: {
        ...config.llm,
        provider: 'openai-compatible',
        model: 'deepseek-v4-flash',
        baseUrl: 'http://gateway.example.com/v1',
        apiKeyEnv: 'KMIND_LLM_API_KEY',
      },
    });

    const { out, result } = await captureOutput(() =>
      cmdBootstrapWizard(ctx, {
        project: 'demo',
        repo: dir,
        env: {},
        prompter: scripted({
          // llm?, review?, soft-confirm continue?
          confirm: [false, false, false],
          text: [dir],
          select: ['write'],
        }),
      }),
    );

    const wizard = result as Awaited<ReturnType<typeof cmdBootstrapWizard>>;
    expect(wizard.configured.wrote).toBe(false);
    expect(out).toContain('禁止自动升知识');
    expect(out).toContain('已取消；请先 export 密钥');
  });
});

describe('suggestProjectName', () => {
  it('given repo path when suggest then uses basename', () => {
    expect(suggestProjectName('/Users/me/www/meta-brain')).toBe('meta-brain');
  });

  it('given global basename when suggest then falls back', () => {
    expect(suggestProjectName('/tmp/global')).toBe('my-app');
  });
});
