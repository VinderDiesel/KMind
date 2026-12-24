import { z } from 'zod';
import { AutoReviewPolicySchema } from './auto-review.schema.js';
import { LlmConfigSchema } from './llm.schema.js';
import { SyncConflictPolicyEnum } from './experience.schema.js';

/**
 * One platform's schedule entry under `config.platforms.<descriptorId>`.
 */
export const PlatformScheduleEntrySchema = z.object({
  enabled: z.boolean().default(true),
  /**
   * 5-field cron (min hour dom month dow). Empty/absent = not auto-scheduled.
   */
  schedule: z.string().optional(),
  config: z.record(z.unknown()).default({}),
});
export type PlatformScheduleEntry = z.infer<typeof PlatformScheduleEntrySchema>;

/** Vector embedding providers (see `config.embedding`). */
export const EmbeddingProviderEnum = z.enum([
  'hash',
  'ollama',
  'openai-compatible',
  'transformers',
]);
export type EmbeddingProvider = z.infer<typeof EmbeddingProviderEnum>;

export const KMindConfigSchema = z.object({
  version: z.string(),
  vaultPath: z.string(),
  defaultProject: z.string().default('global'),
  /**
   * ADR-005: LLM provider used by `kmind llm` and `kmind bootstrap run --write`.
   * API keys live in env vars (only `apiKeyEnv` is persisted).
   */
  llm: LlmConfigSchema.default({}),
  /**
   * Vector channel. `hash` = offline deterministic n-gram hashing (default);
   * `ollama` / `openai-compatible` = real semantic models over HTTP;
   * `transformers` = optional local ONNX via `@huggingface/transformers`
   * (not a core dependency). Changing provider/model/dimension re-embeds on
   * the next `kmind reindex`.
   */
  embedding: z
    .object({
      enabled: z.boolean().default(true),
      provider: EmbeddingProviderEnum.default('hash'),
      model: z.string().default('all-MiniLM-L6-v2'),
      dimension: z.number().int().min(16).max(8192).default(384),
      /** Empty → provider default (ollama http://127.0.0.1:11434). */
      baseUrl: z.string().max(2000).default(''),
      /** Env var holding the API key (never persisted). */
      apiKeyEnv: z.string().max(200).default('KMIND_EMBEDDING_API_KEY'),
      timeoutMs: z.number().int().min(500).max(600_000).default(30_000),
      batchSize: z.number().int().min(1).max(512).default(32),
      /** Cosine floor for semantic hits (provider default when unset). */
      minSimilarity: z.number().min(-1).max(1).optional(),
      /** Instruction prefix for query-side text (e5/bge style models). */
      queryPrefix: z.string().max(200).default(''),
      /** Instruction prefix for document-side text. */
      documentPrefix: z.string().max(200).default(''),
      /** Also embed `##` sections (chunk vectors) for section-level recall. */
      chunkVectors: z.boolean().default(true),
      quantization: z.enum(['none', 'sq8']).default('none'),
      adaptiveIndex: z.boolean().default(true),
      hnswThreshold: z.number().default(10_000),
    })
    .default({}),
  capture: z
    .object({
      /** Pull new sessions from platform descriptors into raw/ during compile. */
      autoCapture: z.boolean().default(false),
      /**
       * Allow compiling `sessions/` raw into knowledge.
       * Still requires env `KMIND_COMPILE_SESSIONS=1` (double lock).
       * Default false — session dumps must never become knowledge by accident.
       */
      compileSessions: z.boolean().default(false),
      minConfidence: z.number().default(0.6),
      /** Extra gate when compileSessions is enabled. */
      sessionMinConfidence: z.number().default(0.9),
      dedupThreshold: z.number().default(0.92),
      /**
       * Run assessCaptureQuality on every manual compile (root quality gate).
       * Failed raw stays pending and does not become an asset.
       */
      requireQualityGate: z.boolean().default(true),
      /**
       * Reject manual captures with missing or `global` project.
       * Forces project-scoped knowledge for reliable filters.
       */
      requireProject: z.boolean().default(true),
      /**
       * When true, Skills should prefer kmind_capture_propose → commit.
       * Runtime still allows direct kmind_capture (ADR-002 M6; default off).
       */
      twoPhase: z.boolean().default(false),
      /**
       * When true, title/body topic-drift (code fixture + protocol dump) fails quality gate.
       * Default false — emit hints only (ADR quality dimensions).
       */
      strictTopic: z.boolean().default(false),
    })
    .default({}),
  /**
   * Per-platform schedule entries, keyed by platform descriptor id
   * (formerly `adapters.<name>`; migrated once on read by the schedule CLI).
   */
  platforms: z.record(PlatformScheduleEntrySchema).default({}),
  /**
   * Long-running `kmind schedule start` daemon settings.
   * Per-platform cron lives under `platforms.<id>.schedule`.
   */
  schedule: z
    .object({
      /** When false, daemon ticks but skips due runs (process may still be up). */
      enabled: z.boolean().default(true),
      /** Daemon poll interval in seconds. */
      tickSeconds: z.number().int().min(10).max(300).default(30),
      /** If a previous maintenance run is still in progress. */
      overlap: z.enum(['skip']).default('skip'),
      /**
       * After adapter maintenance (and on healthCheck.schedule), refresh
       * ADR-002 evolution queue (coverage + lint todos). Never auto-captures.
       */
      evolutionScan: z.boolean().default(true),
    })
    .default({}),
  healthCheck: z
    .object({
      /** Cron for evolution/lint scan when daemon is running (ADR-002). */
      schedule: z.string().default('0 9 * * 1'),
      expiryDays: z.number().default(30),
      /** Warn when architecture_design / code_snippet lack codeAnchors. */
      requireCodeAnchors: z.boolean().default(true),
    })
    .default({}),
  /**
   * Dual-vault search (project + personal experience). Team strategy in project config.
   */
  search: z
    .object({
      scope: z.enum(['all', 'project', 'personal']).default('all'),
      /** Multiplier on personal RRF scores (project stays 1.0). */
      personalWeight: z.number().min(0).max(2).default(0.85),
      rrfK: z.number().int().min(1).max(200).default(60),
      /** Cap personal hits as a fraction of limit. */
      personalMaxRatio: z.number().min(0).max(1).default(0.5),
    })
    .default({}),
  /**
   * Require recent pack/search before project capture when gate=block.
   */
  recall: z
    .object({
      gate: z.enum(['off', 'warn', 'block']).default('warn'),
      windowHours: z.number().int().min(1).max(168).default(24),
    })
    .default({}),
  /**
   * Project organize mode for schedule/daemon (harness still owns deep dig).
   */
  organize: z
    .object({
      mode: z.enum(['off', 'proposals', 'auto']).default('off'),
      schedule: z.string().default('0 9 * * 1'),
      autoReview: AutoReviewPolicySchema,
    })
    .default({}),
  /**
   * Platform session ingest (M2). Default draft — never auto-publish without
   * an explicit ingest.autoReview policy (same valve pattern as organize).
   */
  ingest: z
    .object({
      enabled: z.boolean().default(false),
      policy: z.enum(['off', 'draft', 'auto']).default('draft'),
      /** 5-field cron for the daemon ingest job. Empty string disables. */
      schedule: z.string().default('0 * * * *'),
      minMessages: z.number().int().min(1).default(4),
      maxPerRun: z.number().int().min(1).default(20),
      sources: z
        .array(
          z.object({
            platform: z.string().min(1),
            glob: z.string().min(1),
            format: z.string().min(1),
          }),
        )
        .default([]),
      /** Required for policy=auto; missing → degrade to draft. */
      autoReview: AutoReviewPolicySchema,
    })
    .default({}),
  mcp: z
    .object({
      autoApprove: z.array(z.string()).default([]),
      sampleRate: z.number().min(0).max(1).default(0.01),
      cacheSize: z.number().default(256),
      cacheTtlSeconds: z.number().default(30),
    })
    .default({}),
  encryption: z
    .object({
      enabled: z.boolean().default(false),
    })
    .default({}),
  /**
   * Fact freshness on knowledge cards. Missing judge weights keep the rule path.
   */
  freshness: z
    .object({
      /** Drop deprecated, expired, and superseded cards from search/pack. */
      filterStale: z.boolean().default(true),
      /** Title Jaccard at or above this suggests supersede when a conflict word hits. */
      supersedeScore: z.number().min(0).max(1).default(0.55),
      /** Minimum model confidence before a silent rule is filled in. */
      modelConfidence: z.number().min(0).max(1).default(0.75),
      /** Directory containing weights.json. Default walks cwd for the package artifact. */
      modelDir: z.string().max(1000).optional(),
    })
    .default({}),
  /**
   * ADR-003: Codegraph CLI adapter (symbol survival + pack callers).
   * Does not read `.codegraph/` SQLite from core.
   */
  codegraph: z
    .object({
      /** When false, skip symbol enrichment and pack callers. */
      enabled: z.boolean().default(true),
      /**
       * When true and Codegraph unavailable, coverage gets
       * `codegraph_required_unavailable` (vetoes complete for projects
       * that have symbol anchors). Default: warn only.
       */
      required: z.boolean().default(false),
      /** Executable name or absolute path. */
      command: z.string().default('codegraph'),
      timeoutMs: z.number().int().min(500).max(120_000).default(15_000),
      /** Max callers listed per anchor in pack.anchorImpact. */
      callersLimit: z.number().int().min(1).max(40).default(8),
      /** Max co-citing knowledge cards per anchor. */
      coCiteLimit: z.number().int().min(1).max(20).default(5),
    })
    .default({}),
  /**
   * ADR-004 knowledge-init bootstrap (deterministic × optional local LLM).
   * ADR-005 adds opt-in body writing via `kmind bootstrap run --write`.
   */
  bootstrap: z
    .object({
      /** Relative to vault root; default bootstrap-rules.yaml when present. */
      rulesPath: z.string().optional(),
      /** Optional LLM semantic grouping (default off). */
      llmGrouping: z.boolean().default(false),
      /** Optional LLM planNotes for high-churn groups (default off). */
      llmPlan: z.boolean().default(false),
      /** File-count priority threshold before planNotes LLM call. */
      planPriorityThreshold: z.number().int().nonnegative().default(40),
      llm: z
        .object({
          endpoint: z.string().default('http://127.0.0.1:11434'),
          /** Empty model disables LLM calls even when flags are true. */
          model: z.string().default(''),
          timeoutMs: z.number().int().min(500).max(120_000).default(15_000),
        })
        .default({}),
      /**
       * Automated review for bootstrap LLM writes (`bootstrap wizard` / `run --write`).
       * Skip defining → cards stay draft and stay out of default search.
       */
      autoReview: AutoReviewPolicySchema,
    })
    .default({}),
  /**
   * Personal experience library (global per machine; language → industry → cards).
   * Lives in the personal vault root (not project `.kmind-knowledge/`).
   */
  experience: z
    .object({
      enabled: z.boolean().default(true),
      /**
       * ISO time when interactive first-run setup finished (or was skipped).
       * Used so `experience init` / `sync init` only offer the wizard once.
       */
      setupCompletedAt: z.string().datetime().optional(),
      digest: z
        .object({
          /** Cron for daily experience digest when schedule daemon runs. */
          schedule: z.string().default('0 9 * * *'),
        })
        .default({}),
      /**
       * Mine personal experience from registered local git repos
       * (commit history + uncommitted diffs → draft cards).
       */
      mine: z
        .object({
          enabled: z.boolean().default(true),
          /** Absolute paths of local project git roots to mine. */
          repos: z.array(z.string().min(1)).default([]),
          /** First-run lookback window in days (incremental after cursor). */
          lookbackDays: z.number().int().min(1).max(365).default(30),
          /** Max commits processed per repo per run. */
          maxCommitsPerRun: z.number().int().min(1).max(500).default(50),
          /** Prefer local LLM drafts; fall back to rule cards when unavailable. */
          llmPreferred: z.boolean().default(true),
          /** Cron when schedule daemon should mine (default: every 6h). */
          schedule: z.string().default('0 */6 * * *'),
          /** Min confidence to write a draft card. */
          minConfidence: z.number().min(0).max(1).default(0.55),
        })
        .default({}),
      /**
       * Automated review that may promote mined cards to searchable knowledge.
       * `enabled` stays false until the init wizard explicitly defines this job.
       * Skipping the wizard step must not auto-promote.
       */
      autoReview: AutoReviewPolicySchema,
      sync: z
        .object({
          enabled: z.boolean().default(false),
          remote: z.string().max(2000).optional(),
          branch: z.string().default('main'),
          conflictPolicy: SyncConflictPolicyEnum.default('skip'),
          /** When true, push after successful review approve (still no silent push by default). */
          autoPushOnReview: z.boolean().default(false),
          /**
           * When true, after daily digest batch-confirm, push personal experience git.
           * Draft cards are never pushed until confirmed/published.
           */
          pushAfterDigestConfirm: z.boolean().default(true),
          retry: z
            .object({
              maxAttempts: z.number().int().min(1).max(20).default(5),
              backoffMs: z
                .array(z.number().int().positive())
                .default([5_000, 15_000, 60_000, 300_000, 900_000]),
            })
            .default({}),
        })
        .default({}),
    })
    .default({}),
});
export type KMindConfig = z.infer<typeof KMindConfigSchema>;
