import path from 'node:path';
import { describeLlmConfig } from '@kmind/core';
import { DEFAULT_AUTO_REVIEW_RUBRIC } from '@kmind/shared';
import type { AppContext } from '../context.js';
import { isInteractive } from '../prompt/interactive.js';
import { promptAutoReviewRubric } from './auto-review-prompt.js';
import {
  configureLlmInteractively,
  defaultLlmPrompter,
  providerRequiresApiKey,
  type LlmPrompter,
} from './llm-interactive.js';
import {
  cmdBootstrapRun,
  type BootstrapRunResult,
} from './bootstrap.js';

/** @deprecated Use DEFAULT_AUTO_REVIEW_RUBRIC from @kmind/shared */
export const DEFAULT_BOOTSTRAP_REVIEW_RUBRIC = DEFAULT_AUTO_REVIEW_RUBRIC;

export interface BootstrapWizardOptions {
  /** Pre-fill / skip the project prompt. */
  project?: string;
  /** Pre-fill repo root (default: cwd). */
  repo?: string;
  /** Injectable prompter for tests. */
  prompter?: LlmPrompter;
  /**
   * When true, skip the final write step (config-only walkthrough).
   * Useful for tests that assert config without calling LLM dig.
   */
  skipWrite?: boolean;
  /** Injectable bootstrap run (tests). */
  runBootstrap?: (
    ctx: AppContext,
    options: Parameters<typeof cmdBootstrapRun>[1],
  ) => Promise<BootstrapRunResult>;
  /**
   * Env for LLM key detection (tests). Defaults to `process.env`.
   * Pass `{}` so provider fallbacks like OPENAI_API_KEY cannot leak from the host.
   */
  env?: NodeJS.ProcessEnv;
}

export interface BootstrapWizardResult {
  ran: boolean;
  skippedReason?: string;
  project?: string;
  repoRoot?: string;
  configured: {
    llm: boolean;
    autoReview: boolean;
    wrote: boolean;
    dryRun: boolean;
  };
}

/**
 * Interactive project knowledge-init wizard.
 * Steps: repo → project → LLM → autoReview → optional write (ADR-005).
 * Skipping autoReview keeps LLM cards as draft and out of default search.
 */
export async function cmdBootstrapWizard(
  ctx: AppContext,
  options: BootstrapWizardOptions = {},
): Promise<BootstrapWizardResult> {
  const configured = {
    llm: false,
    autoReview: false,
    wrote: false,
    dryRun: false,
  };

  if (ctx.json) {
    return { ran: false, skippedReason: 'no-wizard', configured };
  }

  const prompter = options.prompter ?? defaultLlmPrompter;
  if (prompter === defaultLlmPrompter && !isInteractive()) {
    return { ran: false, skippedReason: 'non-interactive', configured };
  }
  const env = options.env ?? process.env;

  say('');
  say('[kmind] 项目知识库初始化向导（每项可跳过；跳过自动 review → 只留草稿）');
  say(`[kmind] vault: ${ctx.vault.root}`);
  say('');

  const repoDefault = options.repo?.trim() || process.cwd();
  const repoAnswer = await prompter.text('代码仓库根目录', {
    defaultValue: repoDefault,
    validate: (v) => (v.trim() ? null : '不能为空'),
  });
  if (repoAnswer === null) {
    say('[kmind] 已取消');
    return { ran: false, skippedReason: 'cancelled', configured };
  }
  const repoRoot = path.resolve(repoAnswer.trim());

  const projectHint =
    options.project?.trim() || suggestProjectName(repoRoot);
  const project =
    options.project?.trim() ||
    (await askProject(prompter, projectHint));
  if (!project) {
    say('[kmind] 已取消：未提供 --project');
    return { ran: false, skippedReason: 'cancelled', configured };
  }

  // --- LLM ---
  const wantLlm = await prompter.confirm(
    '配置 LLM（provider / API Key 环境变量名 / model）？密钥不会写入配置',
    { defaultValue: true },
  );
  if (wantLlm) {
    await configureLlmInteractively(ctx, prompter, { askModel: true });
    configured.llm = true;
  } else {
    say('[kmind] 跳过 LLM → 沿用 config.yaml；未配置 model 时无法 --write');
  }

  // --- Auto review (required to promote bootstrap cards into search) ---
  const wantReview = await prompter.confirm(
    '定义自动 review，使通过的卡直接升为可检索项目知识？跳过则只留草稿且默认搜不到',
    { defaultValue: false },
  );
  if (wantReview) {
    const defined = await configureBootstrapAutoReview(ctx, prompter);
    configured.autoReview = defined;
    if (!defined) {
      say('[kmind] 自动 review 未完成 → 禁止自动升知识');
    }
  } else {
    say('[kmind] 跳过自动 review → 禁止自动升知识（草稿不进默认检索）');
  }

  if (options.skipWrite) {
    say('');
    await printDeferredNextSteps(ctx, project, repoRoot, env);
    return {
      ran: true,
      project,
      repoRoot,
      configured,
    };
  }

  // --- Write mode ---
  const mode = await prompter.select<'write' | 'dry-run' | 'plan' | 'skip'>(
    '下一步？',
    [
      {
        value: 'write',
        label: '写入知识库（LLM dig → 质量闸门 → autoReview）',
      },
      {
        value: 'dry-run',
        label: '演练（LLM dig + 质量闸门，不写盘）',
      },
      {
        value: 'plan',
        label: '只出 Dig 计划 / FEATURE_TREE（不调 LLM）',
      },
      { value: 'skip', label: '稍后再跑（只保存本次配置）' },
    ],
    { initialIndex: 0 },
  );

  if (mode === null || mode === 'skip') {
    say('');
    await printDeferredNextSteps(ctx, project, repoRoot, env);
    return { ran: true, project, repoRoot, configured };
  }

  if (mode === 'write' || mode === 'dry-run') {
    const gate = await guardLlmWriteReady(ctx, prompter, mode, env);
    if (!gate.allow) {
      say('');
      await printDeferredNextSteps(ctx, project, repoRoot, env);
      return { ran: true, project, repoRoot, configured };
    }
  }

  let maxTasks: number | undefined;
  if (mode === 'write' || mode === 'dry-run') {
    const maxRaw = await prompter.text('本批最多处理几个 DigTask（空=不限制）', {
      defaultValue: '5',
      validate: (v) => {
        const t = v.trim();
        if (!t) return null;
        const n = Number(t);
        return Number.isInteger(n) && n >= 1 && n <= 10_000
          ? null
          : '请输入 1–10000 的整数，或留空';
      },
    });
    if (maxRaw === null) {
      say('[kmind] 已取消写入');
      return { ran: true, project, repoRoot, configured };
    }
    if (maxRaw.trim()) maxTasks = Number(maxRaw.trim());
  }

  configured.wrote = mode === 'write';
  configured.dryRun = mode === 'dry-run';

  say('');
  const runBootstrap = options.runBootstrap ?? cmdBootstrapRun;
  const runResult = await runBootstrap(ctx, {
    project,
    repo: repoRoot,
    write: mode === 'write',
    dryRun: mode === 'dry-run',
    ...(maxTasks === undefined ? {} : { maxTasks }),
  });

  say('');
  if (mode === 'write') {
    const captured = runResult.build?.stats.cardsCaptured ?? 0;
    if (captured > 0) {
      say(
        `[kmind] 写库完成（本批 cards+=${captured}）。验收：kmind coverage --project ${project}` +
          (configured.autoReview
            ? '（通过 autoReview 的卡已进入默认检索）'
            : '（未定义 autoReview：草稿默认搜不到）'),
      );
    } else {
      configured.wrote = false;
      say(
        `[kmind] 写库未写入任何卡片（writeOutcome=${runResult.writeOutcome}）。见上方 build/note；修好 LLM 后再 --write。`,
      );
    }
  } else if (mode === 'dry-run') {
    say('[kmind] 演练结束。正式写入前建议：');
    await printWriteChain(ctx, project, repoRoot, env);
  } else {
    say('[kmind] 计划已就绪。正式写入前建议：');
    await printWriteChain(ctx, project, repoRoot, env);
  }

  return { ran: true, project, repoRoot, configured };
}

/**
 * Suggest a project id from the repo directory name (never `global`).
 */
export function suggestProjectName(repoRoot: string): string {
  const base = path.basename(path.resolve(repoRoot)).trim();
  if (!base || base === 'global' || base === '.' || base === '..') {
    return 'my-app';
  }
  return base;
}

async function askProject(
  prompter: LlmPrompter,
  defaultValue?: string,
): Promise<string | null> {
  const answer = await prompter.text('项目名（禁止 global）', {
    ...(defaultValue ? { defaultValue } : {}),
    validate: (v) => {
      const t = v.trim();
      if (!t) return '不能为空';
      if (t === 'global') return '禁止使用 global';
      return null;
    },
  });
  return answer?.trim() || null;
}

/**
 * Persist bootstrap.autoReview. Incomplete answers leave promotion disabled.
 * @returns whether promotion was enabled
 */
async function configureBootstrapAutoReview(
  ctx: AppContext,
  prompter: LlmPrompter,
): Promise<boolean> {
  const config = await ctx.vault.getConfig();
  const current = config.bootstrap.autoReview;

  const rubric = await promptAutoReviewRubric(prompter, current.rubric);
  if (!rubric) {
    return false;
  }

  const minConfRaw = await prompter.text('自动升知识的最低置信度（0–1）', {
    defaultValue: String(current.minConfidence ?? 0.7),
    validate: (v) => {
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 && n <= 1 ? null : '请输入 0–1 数字';
    },
  });
  if (minConfRaw === null) return false;

  const requireQualityGate = await prompter.confirm(
    '必须通过质量闸门才升知识？',
    { defaultValue: current.requireQualityGate !== false },
  );
  const llmReview = await prompter.confirm(
    '再用 LLM 按上面的标准二审？未配置 LLM 时不会升知识',
    { defaultValue: current.llmReview !== false },
  );

  config.bootstrap = {
    ...config.bootstrap,
    autoReview: {
      ...current,
      enabled: true,
      definedAt: new Date().toISOString(),
      rubric: rubric.trim(),
      minConfidence: Number(minConfRaw),
      requireQualityGate,
      allowRuleFallback: false,
      llmReview,
      promoteTo: 'reviewed',
    },
  };
  await ctx.vault.saveConfig(config);
  say(
    `[kmind] 项目自动 review 已启用：minConfidence=${minConfRaw} quality=${requireQualityGate} llm=${llmReview}`,
  );
  return true;
}

/**
 * Block or soft-confirm write/dry-run when the API key is missing.
 */
async function guardLlmWriteReady(
  ctx: AppContext,
  prompter: LlmPrompter,
  mode: 'write' | 'dry-run',
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ allow: boolean }> {
  const status = describeLlmConfig(await ctx.vault.getConfig(), {}, env);
  if (!status.model) {
    say('[kmind] LLM model 未配置 → 无法 dig；请先 kmind llm set / wizard 配 model');
    return { allow: false };
  }
  if (status.apiKeyPresent) return { allow: true };

  if (providerRequiresApiKey(status.provider)) {
    say(
      `[kmind] 环境变量 ${status.apiKeyEnv} 未设置（provider=${status.provider}）→ 禁止${mode === 'write' ? '写库' : '演练'}`,
    );
    say(`[kmind] 请先：export ${status.apiKeyEnv}=<key> && kmind llm test`);
    return { allow: false };
  }

  if (status.provider === 'openai-compatible') {
    say(
      `[kmind] 警告：apiKeyEnv=${status.apiKeyEnv} present=false；网关若需鉴权则${mode === 'write' ? '写库' : '演练'}几乎必失败`,
    );
    const proceed = await prompter.confirm(
      '密钥未就绪，仍继续？（本地免 key 网关可选 y）',
      { defaultValue: false },
    );
    if (!proceed) {
      say('[kmind] 已取消；请先 export 密钥并 kmind llm test');
      return { allow: false };
    }
  }

  return { allow: true };
}

async function printDeferredNextSteps(
  ctx: AppContext,
  project: string,
  repoRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  say('[kmind] 配置已保存。建议按顺序：');
  await printWriteChain(ctx, project, repoRoot, env);
}

async function printWriteChain(
  ctx: AppContext,
  project: string,
  repoRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const status = describeLlmConfig(await ctx.vault.getConfig(), {}, env);
  if (!status.apiKeyPresent && status.provider !== 'ollama') {
    say(`  1. export ${status.apiKeyEnv}=<key>`);
    say('  2. kmind llm test');
    say(
      `  3. kmind bootstrap run --project ${project} --repo ${repoRoot} --write`,
    );
  } else {
    say('  1. kmind llm test');
    say(
      `  2. kmind bootstrap run --project ${project} --repo ${repoRoot} --write`,
    );
  }
}

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}
