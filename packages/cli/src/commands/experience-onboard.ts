import { assertValidCron, discoverMineRepos, registerMineRepo } from '@kmind/core';
import path from 'node:path';
import type { AppContext } from '../context.js';
import { isInteractive } from '../prompt/interactive.js';
import { promptAutoReviewRubric } from './auto-review-prompt.js';
import {
  configureLlmInteractively,
  defaultLlmPrompter,
  type LlmPrompter,
} from './llm-interactive.js';

export interface ExperienceOnboardOptions {
  /** Force wizard even if setupCompletedAt is set. */
  force?: boolean;
  /** Skip wizard entirely (CI / --no-wizard). */
  skip?: boolean;
  /** Injectable prompter for tests. */
  prompter?: LlmPrompter;
}

export interface ExperienceOnboardResult {
  ran: boolean;
  skippedReason?: string;
  configured: {
    llm: boolean;
    embedding: boolean;
    schedule: boolean;
    mine: boolean;
    mineSources?: boolean;
    syncConfirm: boolean;
    autoReview: boolean;
  };
}

/**
 * First-run interactive setup for personal experience vault.
 * Each section can be skipped (keep schema defaults). Never writes API keys.
 */
export async function runExperienceOnboardWizard(
  ctx: AppContext,
  options: ExperienceOnboardOptions = {},
): Promise<ExperienceOnboardResult> {
  const configured = {
    llm: false,
    embedding: false,
    schedule: false,
    mine: false,
    mineSources: false,
    syncConfirm: false,
    autoReview: false,
  };

  if (options.skip || ctx.json) {
    return { ran: false, skippedReason: 'no-wizard', configured };
  }

  const config = await ctx.vault.getConfig();
  if (config.experience.setupCompletedAt && !options.force) {
    return { ran: false, skippedReason: 'already-completed', configured };
  }

  const prompter = options.prompter ?? defaultLlmPrompter;
  if (prompter === defaultLlmPrompter && !isInteractive()) {
    return { ran: false, skippedReason: 'non-interactive', configured };
  }

  say('');
  say('[kmind] 个人经验库首次配置（每项可跳过 → 使用默认）');
  say(`[kmind] vault: ${ctx.vault.root}`);
  say('');

  // --- LLM ---
  const wantLlm = await prompter.confirm(
    '配置 LLM（provider / API Key 环境变量名 / model）？密钥不会写入配置',
    { defaultValue: false },
  );
  if (wantLlm) {
    await configureLlmInteractively(ctx, prompter, { askModel: true });
    configured.llm = true;
  } else {
    say('[kmind] 跳过 LLM → 默认 ollama/未设 model；mine 将规则降级');
  }

  // --- Embedding ---
  const wantEmbed = await prompter.confirm('配置 Embedding（语义检索）？', {
    defaultValue: false,
  });
  if (wantEmbed) {
    await configureEmbedding(ctx, prompter);
    configured.embedding = true;
  } else {
    say('[kmind] 跳过 Embedding → enabled=true model=all-MiniLM-L6-v2 dim=384');
  }

  // --- Schedule daemon ---
  const wantSchedule = await prompter.confirm(
    '配置 Schedule（daemon tick / 日报 / mine 定时）？',
    { defaultValue: false },
  );
  if (wantSchedule) {
    await configureSchedule(ctx, prompter);
    configured.schedule = true;
  } else {
    say(
      '[kmind] 跳过 Schedule → enabled=true tick=30s；digest=0 9 * * *；mine=0 */6 * * *',
    );
  }

  // --- Mine defaults ---
  const wantMine = await prompter.confirm(
    '配置 Mine（回看天数 / LLM 优先 / 置信度）？',
    { defaultValue: false },
  );
  if (wantMine) {
    await configureMine(ctx, prompter);
    configured.mine = true;
  } else {
    say('[kmind] 跳过 Mine → lookbackDays=30 llmPreferred=true minConfidence=0.55');
  }

  const wantSources = await prompter.confirm(
    '登记本地挖掘来源（git 仓路径，或扫描目录发现含 .kmind-knowledge 的仓）？',
    { defaultValue: false },
  );
  if (wantSources) {
    const ok = await configureMineSources(ctx, prompter);
    configured.mineSources = ok;
  } else {
    say('[kmind] 跳过挖掘来源 → 稍后 `kmind experience mine register` 或 discover');
  }

  // --- Sync confirm push ---
  const wantSync = await prompter.confirm(
    '配置确认草稿后是否自动 push 个人 Git？',
    { defaultValue: false },
  );
  if (wantSync) {
    await configureSyncConfirm(ctx, prompter);
    configured.syncConfirm = true;
  } else {
    say('[kmind] 跳过 Sync 确认策略 → pushAfterDigestConfirm=true');
  }

  // --- Auto review (required to promote mined cards into search) ---
  const wantReview = await prompter.confirm(
    '定义自动 review，使通过的卡直接升为可检索知识？跳过则 mine 只留草稿且默认搜不到',
    { defaultValue: false },
  );
  if (wantReview) {
    const defined = await configureAutoReview(ctx, prompter);
    configured.autoReview = defined;
    if (!defined) {
      say('[kmind] 自动 review 未完成 → 禁止自动升知识');
    }
  } else {
    say('[kmind] 跳过自动 review → 禁止自动升知识（草稿不进默认检索）');
  }

  await markSetupCompleted(ctx);
  say('');
  say('[kmind] 首次配置完成。稍后可改：kmind llm provider / 编辑 config.yaml');
  say(
    '[kmind] 下一步：kmind schedule install --vault personal --jobs experience_mine --jobs experience_digest；kmind daemon install',
  );

  return { ran: true, configured };
}

async function configureEmbedding(
  ctx: AppContext,
  prompter: LlmPrompter,
): Promise<void> {
  const config = await ctx.vault.getConfig();
  const enabled = await prompter.confirm('启用 embedding？', {
    defaultValue: config.embedding.enabled !== false,
  });
  const model = await prompter.text('Embedding model', {
    defaultValue: config.embedding.model || 'all-MiniLM-L6-v2',
  });
  if (model === null) {
    say('[kmind] Embedding 已取消，保留原值');
    return;
  }
  const dimRaw = await prompter.text('Embedding dimension', {
    defaultValue: String(config.embedding.dimension || 384),
    validate: (v) => {
      const n = Number(v);
      return Number.isInteger(n) && n > 0 && n <= 4096
        ? null
        : '请输入 1–4096 的整数';
    },
  });
  if (dimRaw === null) {
    say('[kmind] Embedding 已取消，保留原值');
    return;
  }
  config.embedding = {
    ...config.embedding,
    enabled,
    model: model.trim(),
    dimension: Number(dimRaw),
  };
  await ctx.vault.saveConfig(config);
  say(
    `[kmind] Embedding 已保存：enabled=${enabled} model=${model.trim()} dim=${dimRaw}`,
  );
}

async function configureSchedule(
  ctx: AppContext,
  prompter: LlmPrompter,
): Promise<void> {
  const config = await ctx.vault.getConfig();
  const enabled = await prompter.confirm('启用 schedule daemon？', {
    defaultValue: config.schedule.enabled !== false,
  });
  const tickRaw = await prompter.text('Daemon tickSeconds（10–300）', {
    defaultValue: String(config.schedule.tickSeconds || 30),
    validate: (v) => {
      const n = Number(v);
      return Number.isInteger(n) && n >= 10 && n <= 300
        ? null
        : '请输入 10–300 的整数';
    },
  });
  if (tickRaw === null) {
    say('[kmind] Schedule 已取消，保留原值');
    return;
  }

  const digestCron = await prompter.text('经验日报 cron（5 段）', {
    defaultValue: config.experience.digest.schedule || '0 9 * * *',
    validate: validateCron,
  });
  if (digestCron === null) {
    say('[kmind] Schedule 已取消，保留原值');
    return;
  }
  const mineCron = await prompter.text('经验 mine cron（5 段）', {
    defaultValue: config.experience.mine.schedule || '0 */6 * * *',
    validate: validateCron,
  });
  if (mineCron === null) {
    say('[kmind] Schedule 已取消，保留原值');
    return;
  }

  config.schedule = {
    ...config.schedule,
    enabled,
    tickSeconds: Number(tickRaw),
  };
  config.experience = {
    ...config.experience,
    digest: { ...config.experience.digest, schedule: digestCron.trim() },
    mine: { ...config.experience.mine, schedule: mineCron.trim() },
  };
  await ctx.vault.saveConfig(config);
  say(
    `[kmind] Schedule 已保存：enabled=${enabled} tick=${tickRaw}s digest=${digestCron.trim()} mine=${mineCron.trim()}`,
  );
}

async function configureMineSources(
  ctx: AppContext,
  prompter: LlmPrompter,
): Promise<boolean> {
  const useDiscover = await prompter.confirm(
    '自动扫描目录发现项目仓（含 .kmind-knowledge/config.yaml）？选否则手动输入路径',
    { defaultValue: true },
  );
  let repos: string[] = [];
  if (useDiscover) {
    const root = await prompter.text('扫描根目录', {
      defaultValue: process.cwd(),
    });
    if (root === null) return false;
    const depthRaw = await prompter.text('最大深度（0–8）', {
      defaultValue: '4',
      validate: (v) => {
        const n = Number(v);
        return Number.isInteger(n) && n >= 0 && n <= 8
          ? null
          : '请输入 0–8 的整数';
      },
    });
    if (depthRaw === null) return false;
    repos = await discoverMineRepos({
      root: root.trim(),
      depth: Number(depthRaw),
    });
    say(`[kmind] 发现 ${repos.length} 个候选仓`);
    for (const r of repos) say(`  - ${r}`);
  } else {
    const paths = await prompter.text('仓库路径（逗号或换行分隔）', {
      defaultValue: '',
    });
    if (paths === null) return false;
    repos = paths
      .split(/[\n,]+/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => path.resolve(p));
  }
  if (repos.length === 0) {
    say('[kmind] 无来源可登记');
    return false;
  }
  for (const repo of repos) {
    try {
      const { added } = await registerMineRepo(ctx.vault, repo);
      say(`[kmind] ${added ? '已登记' : '已存在'} ${repo}`);
    } catch (err) {
      say(
        `[kmind] 跳过 ${repo}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return true;
}

async function configureMine(
  ctx: AppContext,
  prompter: LlmPrompter,
): Promise<void> {
  const config = await ctx.vault.getConfig();
  const lookbackRaw = await prompter.text('首次 dig 回看天数（1–365）', {
    defaultValue: String(config.experience.mine.lookbackDays || 30),
    validate: (v) => {
      const n = Number(v);
      return Number.isInteger(n) && n >= 1 && n <= 365
        ? null
        : '请输入 1–365 的整数';
    },
  });
  if (lookbackRaw === null) {
    say('[kmind] Mine 已取消，保留原值');
    return;
  }
  const llmPreferred = await prompter.confirm('Mine 写卡优先使用 LLM？', {
    defaultValue: config.experience.mine.llmPreferred !== false,
  });
  const minConfRaw = await prompter.text('最低置信度（0–1）', {
    defaultValue: String(config.experience.mine.minConfidence ?? 0.55),
    validate: (v) => {
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 && n <= 1 ? null : '请输入 0–1 数字';
    },
  });
  if (minConfRaw === null) {
    say('[kmind] Mine 已取消，保留原值');
    return;
  }

  config.experience = {
    ...config.experience,
    mine: {
      ...config.experience.mine,
      lookbackDays: Number(lookbackRaw),
      llmPreferred,
      minConfidence: Number(minConfRaw),
      enabled: true,
    },
  };
  await ctx.vault.saveConfig(config);
  say(
    `[kmind] Mine 已保存：lookbackDays=${lookbackRaw} llmPreferred=${llmPreferred} minConfidence=${minConfRaw}`,
  );
}

async function configureSyncConfirm(
  ctx: AppContext,
  prompter: LlmPrompter,
): Promise<void> {
  const config = await ctx.vault.getConfig();
  const pushAfter = await prompter.confirm(
    'confirm-drafts 成功后自动 push 个人 Git？',
    {
      defaultValue: config.experience.sync.pushAfterDigestConfirm !== false,
    },
  );
  config.experience = {
    ...config.experience,
    sync: {
      ...config.experience.sync,
      pushAfterDigestConfirm: pushAfter,
    },
  };
  await ctx.vault.saveConfig(config);
  say(`[kmind] Sync 确认策略已保存：pushAfterDigestConfirm=${pushAfter}`);
}

/**
 * Persist an explicit auto-review job. Incomplete answers leave it disabled.
 * @returns whether promotion was enabled
 */
async function configureAutoReview(
  ctx: AppContext,
  prompter: LlmPrompter,
): Promise<boolean> {
  const config = await ctx.vault.getConfig();
  const rubric = await promptAutoReviewRubric(
    prompter,
    config.experience.autoReview.rubric,
  );
  if (!rubric) {
    return false;
  }

  const minConfRaw = await prompter.text('自动升知识的最低置信度（0–1）', {
    defaultValue: String(config.experience.autoReview.minConfidence ?? 0.7),
    validate: (v) => {
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 && n <= 1 ? null : '请输入 0–1 数字';
    },
  });
  if (minConfRaw === null) return false;

  const requireQualityGate = await prompter.confirm(
    '必须通过质量闸门才升知识？',
    { defaultValue: config.experience.autoReview.requireQualityGate !== false },
  );
  const allowRuleFallback = await prompter.confirm(
    '规则降级卡（无 LLM）也允许升知识？',
    { defaultValue: config.experience.autoReview.allowRuleFallback === true },
  );
  const llmReview = await prompter.confirm(
    '再用 LLM 按上面的标准二审？未配置 LLM 时不会升知识',
    { defaultValue: config.experience.autoReview.llmReview !== false },
  );

  config.experience = {
    ...config.experience,
    autoReview: {
      ...config.experience.autoReview,
      enabled: true,
      definedAt: new Date().toISOString(),
      rubric: rubric.trim(),
      minConfidence: Number(minConfRaw),
      requireQualityGate,
      allowRuleFallback,
      llmReview,
      promoteTo: 'reviewed',
    },
  };
  await ctx.vault.saveConfig(config);
  say(
    `[kmind] 自动 review 已启用：minConfidence=${minConfRaw} quality=${requireQualityGate} rule=${allowRuleFallback} llm=${llmReview}`,
  );
  return true;
}

async function markSetupCompleted(ctx: AppContext): Promise<void> {
  const config = await ctx.vault.getConfig();
  config.experience = {
    ...config.experience,
    setupCompletedAt: new Date().toISOString(),
  };
  await ctx.vault.saveConfig(config);
}

function validateCron(value: string): string | null {
  try {
    assertValidCron(value.trim());
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : '非法 cron';
  }
}

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}
