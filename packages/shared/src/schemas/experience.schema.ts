import { z } from 'zod';
import {
  AssetLinkSchema,
  CodeAnchorSchema,
  KnowledgeAssetIdSchema,
  KnowledgeTypeIdSchema,
} from './knowledge-asset.schema.js';

/** Fixed project id for all personal-experience assets (isolates from team vaults). */
export const PERSONAL_EXPERIENCE_PROJECT = 'personal' as const;

/** Built-in industry bucket; users may add more via taxonomy. */
export const GENERAL_INDUSTRY_ID = 'general' as const;

/** Taxonomy / path segment: lowercase snake or kebab. */
export const TaxonomyIdSchema = z
  .string()
  .regex(
    /^[a-z][a-z0-9_-]{0,63}$/,
    'taxonomy id must be lowercase snake/kebab',
  );

export const ExperienceIndustrySchema = z.object({
  id: TaxonomyIdSchema,
  label: z.string().min(1).max(120),
  hubAssetId: KnowledgeAssetIdSchema.optional(),
});
export type ExperienceIndustry = z.infer<typeof ExperienceIndustrySchema>;

export const ExperienceLanguageSchema = z.object({
  id: TaxonomyIdSchema,
  label: z.string().min(1).max(120),
  hubAssetId: KnowledgeAssetIdSchema.optional(),
  industries: z.array(ExperienceIndustrySchema).default([
    { id: GENERAL_INDUSTRY_ID, label: '通用' },
  ]),
});
export type ExperienceLanguage = z.infer<typeof ExperienceLanguageSchema>;

/**
 * Controlled vocabulary for personal experience tree: language → industry → cards.
 */
export const ExperienceTaxonomySchema = z.object({
  version: z.literal('1'),
  languages: z.array(ExperienceLanguageSchema).default([]),
});
export type ExperienceTaxonomy = z.infer<typeof ExperienceTaxonomySchema>;

export const EXPERIENCE_TAXONOMY_VERSION = '1' as const;

export const ExperienceCandidateStatusEnum = z.enum([
  'open',
  'approved',
  'rejected',
  'merged',
]);
export type ExperienceCandidateStatus = z.infer<
  typeof ExperienceCandidateStatusEnum
>;

export const ExperienceCandidateSchema = z.object({
  version: z.literal('1'),
  id: z.string().min(1),
  status: ExperienceCandidateStatusEnum.default('open'),
  language: TaxonomyIdSchema,
  industry: TaxonomyIdSchema.default(GENERAL_INDUSTRY_ID),
  title: z.string().min(1).max(200),
  type: KnowledgeTypeIdSchema,
  content: z.string().min(1),
  confidence: z.number().min(0).max(1).default(0.7),
  sourceKind: z.enum(['manual', 'agent', 'schedule', 'hook']).default('manual'),
  sourceRef: z.string().optional(),
  related: z.array(z.string()).default([]),
  links: z.array(AssetLinkSchema).default([]),
  anchors: z.array(CodeAnchorSchema).default([]),
  dedupHits: z
    .array(
      z.object({
        assetId: KnowledgeAssetIdSchema,
        score: z.number().min(0).max(1),
        kind: z.enum(['duplicate', 'supersedes', 'related']),
      }),
    )
    .default([]),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  resolvedAt: z.string().datetime().optional(),
  assetId: KnowledgeAssetIdSchema.optional(),
  notes: z.string().optional(),
});
export type ExperienceCandidate = z.infer<typeof ExperienceCandidateSchema>;

export const EXPERIENCE_CANDIDATE_VERSION = '1' as const;

export const ExperienceDigestItemSchema = z.object({
  kind: z.enum([
    'new_asset',
    'updated_asset',
    'candidate',
    'merge_suggest',
    'retire_suggest',
    'taxonomy_gap',
    'sync_status',
  ]),
  severity: z.enum(['high', 'medium', 'low']).default('medium'),
  language: TaxonomyIdSchema.optional(),
  industry: TaxonomyIdSchema.optional(),
  assetId: KnowledgeAssetIdSchema.optional(),
  candidateId: z.string().optional(),
  title: z.string().min(1),
  message: z.string().min(1),
  confidence: z.number().min(0).max(1).optional(),
});
export type ExperienceDigestItem = z.infer<typeof ExperienceDigestItemSchema>;

export const ExperienceDigestSchema = z.object({
  version: z.literal('1'),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  generatedAt: z.string().datetime(),
  vaultPath: z.string().min(1),
  summary: z.object({
    newAssets: z.number().int().nonnegative(),
    updatedAssets: z.number().int().nonnegative(),
    openCandidates: z.number().int().nonnegative(),
    mergeSuggests: z.number().int().nonnegative(),
    retireSuggests: z.number().int().nonnegative(),
    taxonomyGaps: z.number().int().nonnegative(),
  }),
  items: z.array(ExperienceDigestItemSchema).default([]),
});
export type ExperienceDigest = z.infer<typeof ExperienceDigestSchema>;

export const EXPERIENCE_DIGEST_VERSION = '1' as const;

export const SyncConflictPolicyEnum = z.enum(['skip', 'overwrite', 'rename']);
export type SyncConflictPolicy = z.infer<typeof SyncConflictPolicyEnum>;

export const PersonalSyncStateSchema = z.object({
  version: z.literal('1'),
  remote: z.string().optional(),
  branch: z.string().default('main'),
  lastPushAt: z.string().datetime().optional(),
  lastPullAt: z.string().datetime().optional(),
  lastError: z.string().optional(),
  lastOk: z.boolean().optional(),
  ahead: z.number().int().nonnegative().optional(),
  behind: z.number().int().nonnegative().optional(),
  pendingRetries: z.number().int().nonnegative().default(0),
});
export type PersonalSyncState = z.infer<typeof PersonalSyncStateSchema>;

export const PERSONAL_SYNC_STATE_VERSION = '1' as const;

export const SyncQueueItemSchema = z.object({
  id: z.string().min(1),
  action: z.enum(['push', 'pull']),
  enqueuedAt: z.string().datetime(),
  attempts: z.number().int().nonnegative().default(0),
  lastError: z.string().optional(),
  nextAttemptAt: z.string().datetime().optional(),
});
export type SyncQueueItem = z.infer<typeof SyncQueueItemSchema>;

/**
 * Metadata required on personal experience cards (`project === personal`).
 */
export const ExperienceAssetMetaSchema = z.object({
  language: TaxonomyIdSchema,
  industry: TaxonomyIdSchema,
  scenario: z.string().max(500).optional(),
  boundary: z.string().max(1000).optional(),
  verifiedAt: z.string().datetime().optional(),
  sourceKind: z
    .enum(['manual', 'agent', 'candidate', 'git_commit', 'git_working_tree'])
    .optional(),
  isLanguageHub: z.boolean().optional(),
  isIndustryHub: z.boolean().optional(),
  /** Git mine provenance. */
  mineRepo: z.string().optional(),
  mineCommit: z.string().optional(),
  mineUnitId: z.string().optional(),
});
export type ExperienceAssetMeta = z.infer<typeof ExperienceAssetMetaSchema>;

export const GitChangeKindEnum = z.enum(['commit', 'working_tree']);
export type GitChangeKind = z.infer<typeof GitChangeKindEnum>;

export const GitDiffFileSchema = z.object({
  path: z.string().min(1),
  status: z.string().min(1),
  patch: z.string().default(''),
  truncated: z.boolean().default(false),
});
export type GitDiffFile = z.infer<typeof GitDiffFileSchema>;

/**
 * One mineable change unit (a commit or the current dirty working tree).
 */
export const GitChangeUnitSchema = z.object({
  id: z.string().min(1),
  kind: GitChangeKindEnum,
  repoRoot: z.string().min(1),
  commitSha: z.string().optional(),
  subject: z.string().default(''),
  author: z.string().optional(),
  committedAt: z.string().optional(),
  files: z.array(GitDiffFileSchema).default([]),
  languageHint: TaxonomyIdSchema.optional(),
  industryHint: TaxonomyIdSchema.optional(),
});
export type GitChangeUnit = z.infer<typeof GitChangeUnitSchema>;

export const ExperienceMineCursorSchema = z.object({
  version: z.literal('1'),
  /** repoRoot → last processed commit SHA (or ISO watermark). */
  repos: z
    .record(
      z.object({
        lastCommitSha: z.string().optional(),
        lastMinedAt: z.string().datetime(),
        lookbackStartedAt: z.string().datetime().optional(),
      }),
    )
    .default({}),
});
export type ExperienceMineCursor = z.infer<typeof ExperienceMineCursorSchema>;

export const EXPERIENCE_MINE_CURSOR_VERSION = '1' as const;

export const ExperienceMineReportSchema = z.object({
  version: z.literal('1'),
  ranAt: z.string().datetime(),
  repos: z.array(z.string()),
  unitsScanned: z.number().int().nonnegative(),
  draftsCreated: z.number().int().nonnegative(),
  /** Cards promoted to searchable knowledge by the defined auto-review job. */
  promoted: z.number().int().nonnegative().default(0),
  skipped: z.number().int().nonnegative(),
  llmUsed: z.boolean(),
  llmFallback: z.boolean(),
  errors: z.array(z.string()).default([]),
  draftIds: z.array(z.string()).default([]),
});
export type ExperienceMineReport = z.infer<typeof ExperienceMineReportSchema>;

export const EXPERIENCE_MINE_REPORT_VERSION = '1' as const;
