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
import { runExperienceOnboardWizard } from './experience-onboard.js';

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
    async text() {
      return text.length > 0 ? text.shift()! : null;
    },
    async select<T>(_m: string, _c: SelectChoice<T>[]) {
      return (select.shift() as T | undefined) ?? null;
    },
  };
}

describe('experience onboard wizard', () => {
  let dir: string;
  let store: SqliteStore;
  let ctx: AppContext;

  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-onboard-'));
    const vault = createVault(dir);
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
      vaultScope: 'personal',
    };
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('given skip option when run then does not mark setup', async () => {
    const result = await runExperienceOnboardWizard(ctx, { skip: true });
    expect(result.ran).toBe(false);
    expect(result.skippedReason).toBe('no-wizard');
    const config = await ctx.vault.getConfig();
    expect(config.experience.setupCompletedAt).toBeUndefined();
  });

  it('given all confirms false when run then marks setup completed', async () => {
    const result = await runExperienceOnboardWizard(ctx, {
      prompter: scripted({
        confirm: [false, false, false, false, false, false],
      }),
    });
    expect(result.ran).toBe(true);
    expect(result.configured.llm).toBe(false);
    const config = await ctx.vault.getConfig();
    expect(config.experience.setupCompletedAt).toBeTruthy();
  });

  it('given already completed when run then skips', async () => {
    const config = await ctx.vault.getConfig();
    config.experience.setupCompletedAt = new Date().toISOString();
    await ctx.vault.saveConfig(config);

    const result = await runExperienceOnboardWizard(ctx, {
      prompter: scripted({ confirm: [true] }),
    });
    expect(result.ran).toBe(false);
    expect(result.skippedReason).toBe('already-completed');
  });

  it('given embedding step when configured then persists values', async () => {
    // confirms: llm, embed?, embed.enabled, schedule, mine, sync
    const result = await runExperienceOnboardWizard(ctx, {
      prompter: scripted({
        confirm: [false, true, true, false, false, false, false],
        text: ['bge-small', '512'],
      }),
    });
    expect(result.ran).toBe(true);
    expect(result.configured.embedding).toBe(true);
    const config = await ctx.vault.getConfig();
    expect(config.embedding.model).toBe('bge-small');
    expect(config.embedding.dimension).toBe(512);
    expect(config.embedding.enabled).toBe(true);
  });

  it('given mine step when configured then persists lookback', async () => {
    // confirms: llm, embed, schedule, mine?, mine.llmPreferred, sync
    const result = await runExperienceOnboardWizard(ctx, {
      prompter: scripted({
        confirm: [false, false, false, true, true, false, false],
        text: ['14', '0.6'],
      }),
    });
    expect(result.ran).toBe(true);
    expect(result.configured.mine).toBe(true);
    const config = await ctx.vault.getConfig();
    expect(config.experience.mine.lookbackDays).toBe(14);
    expect(config.experience.mine.llmPreferred).toBe(true);
    expect(config.experience.mine.minConfidence).toBe(0.6);
    expect(config.experience.autoReview.enabled).toBe(false);
  });

  it('given auto review answers when defined then enables promotion', async () => {
    const result = await runExperienceOnboardWizard(ctx, {
      prompter: scripted({
        confirm: [false, false, false, false, false, false, true, true, false, false],
        text: ['只收可复用的工程经验，拒绝流水账', '0.75'],
      }),
    });
    expect(result.configured.autoReview).toBe(true);
    const config = await ctx.vault.getConfig();
    expect(config.experience.autoReview.enabled).toBe(true);
    expect(config.experience.autoReview.definedAt).toBeTruthy();
    expect(config.experience.autoReview.rubric).toContain('可复用');
    expect(config.experience.autoReview.minConfidence).toBe(0.75);
    expect(config.experience.autoReview.llmReview).toBe(false);
  });

  it('given empty auto review rubric when defined then adopts builtin standard', async () => {
    const { DEFAULT_AUTO_REVIEW_RUBRIC } = await import('@kmind/shared');
    const result = await runExperienceOnboardWizard(ctx, {
      prompter: scripted({
        confirm: [false, false, false, false, false, false, true, true, false, true],
        text: ['', '0.7'],
      }),
    });
    expect(result.configured.autoReview).toBe(true);
    const config = await ctx.vault.getConfig();
    expect(config.experience.autoReview.rubric).toBe(DEFAULT_AUTO_REVIEW_RUBRIC);
  });

  it('given auto review skipped when wizard finishes then promotion stays off', async () => {
    await runExperienceOnboardWizard(ctx, {
      prompter: scripted({
        confirm: [false, false, false, false, false, false],
      }),
    });
    const config = await ctx.vault.getConfig();
    expect(config.experience.autoReview.enabled).toBe(false);
  });
});
