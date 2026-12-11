import { z } from 'zod';
import type {
  AutoReviewPolicy,
  KnowledgeAsset,
  KnowledgeType,
} from '@kmind/shared';
import type { LlmClient } from '../llm/types.js';
import { assessCaptureQuality } from '../compiler/capture-quality.js';
import type { AssetTypeRegistry } from '../asset-types/registry.js';
import type { MineDraftCard } from './mine-draft.js';

export type { AutoReviewPolicy };

export interface AutoReviewDecision {
  promote: boolean;
  promoteTo: 'reviewed' | 'published';
  reasons: string[];
}

export interface AutoReviewCard {
  title: string;
  type: KnowledgeType;
  content: string;
  confidence: number;
  decidedBy: 'llm' | 'rule';
}

const LlmReviewSchema = z.object({
  accept: z.boolean(),
  reason: z.string().max(800).optional(),
});

/**
 * True when an auto-written card is still a draft and must stay out of default search.
 * Covers personal mine (`mineUnitId`) and project bootstrap (`bootstrapTaskId`).
 */
export function isPendingAutoDraft(asset: {
  status: string;
  metadata?: Record<string, unknown>;
}): boolean {
  if (asset.status !== 'draft') return false;
  const meta = asset.metadata ?? {};
  if (typeof meta.mineUnitId === 'string' && meta.mineUnitId) return true;
  if (typeof meta.bootstrapTaskId === 'string' && meta.bootstrapTaskId) {
    return true;
  }
  const source = meta.autoSource;
  return source === 'mine' || source === 'bootstrap';
}

/** @deprecated Prefer isPendingAutoDraft */
export function isPendingMineDraft(asset: {
  status: string;
  metadata?: Record<string, unknown>;
}): boolean {
  return isPendingAutoDraft(asset);
}

/**
 * Drop pending auto drafts unless the caller asked for an explicit status.
 */
export function omitPendingAutoDrafts<
  T extends { asset: { status: string; metadata?: Record<string, unknown> } },
>(rows: T[], explicitStatus?: string): T[] {
  if (explicitStatus) return rows;
  return rows.filter((row) => !isPendingAutoDraft(row.asset));
}

/** @deprecated Prefer omitPendingAutoDrafts */
export const omitPendingMineDrafts = omitPendingAutoDrafts;

/**
 * Apply the user-defined auto-review job.
 * Disabled or undefined policy never promotes.
 */
export async function reviewAutoDraft(input: {
  draft: AutoReviewCard;
  policy: AutoReviewPolicy;
  llm?: LlmClient | null;
  assetTypes?: AssetTypeRegistry;
  /** Shown to the LLM judge (mine vs bootstrap). */
  judgeRole?: string;
}): Promise<AutoReviewDecision> {
  const policy = input.policy;
  const promoteTo = policy.promoteTo ?? 'reviewed';
  const reasons: string[] = [];

  if (!policy.enabled || !policy.definedAt || !policy.rubric.trim()) {
    return {
      promote: false,
      promoteTo,
      reasons: ['auto_review_not_defined'],
    };
  }

  if (input.draft.confidence < policy.minConfidence) {
    reasons.push(
      `confidence ${input.draft.confidence} < ${policy.minConfidence}`,
    );
  }

  if (!policy.allowRuleFallback && input.draft.decidedBy === 'rule') {
    reasons.push('rule_fallback_not_allowed');
  }

  if (policy.requireQualityGate) {
    const typeDef = input.assetTypes?.get(input.draft.type);
    const quality = assessCaptureQuality(input.draft.content, input.draft.type, {
      title: input.draft.title,
      typeDef,
      incremental: false,
    });
    if (!quality.ok) {
      reasons.push(`quality_gate: ${quality.reasons.join('；')}`);
    }
  }

  if (reasons.length > 0) {
    return { promote: false, promoteTo, reasons };
  }

  if (policy.llmReview) {
    if (!input.llm) {
      return {
        promote: false,
        promoteTo,
        reasons: ['llm_review_required'],
      };
    }
    const judged = await judgeWithLlm(
      input.llm,
      input.draft,
      policy.rubric,
      input.judgeRole ?? '知识库自动审稿人',
    );
    if (!judged.accept) {
      return {
        promote: false,
        promoteTo,
        reasons: [judged.reason || 'llm_rejected'],
      };
    }
    reasons.push(judged.reason || 'llm_accepted');
  } else {
    reasons.push('gates_passed');
  }

  return { promote: true, promoteTo, reasons };
}

/**
 * Mine-specific alias kept for existing call sites.
 */
export async function reviewMinedDraft(input: {
  draft: MineDraftCard;
  policy: AutoReviewPolicy;
  llm?: LlmClient | null;
  assetTypes?: AssetTypeRegistry;
}): Promise<AutoReviewDecision> {
  return reviewAutoDraft({
    ...input,
    judgeRole: '个人经验库的自动审稿人',
  });
}

async function judgeWithLlm(
  llm: LlmClient,
  draft: AutoReviewCard,
  rubric: string,
  judgeRole: string,
): Promise<{ accept: boolean; reason: string }> {
  const raw = await llm.chat(
    [
      {
        role: 'system',
        content: [
          `你是${judgeRole}。`,
          '严格按下列「审稿标准」分层条款判定；borderline → accept=false。',
          '只输出 JSON：{"accept":boolean,"reason":string}；reason 一句中文主因。',
          '',
          '## 审稿标准',
          rubric.trim(),
        ].join('\n'),
      },
      {
        role: 'user',
        content: [
          `type: ${draft.type}`,
          `confidence: ${draft.confidence}`,
          `decidedBy: ${draft.decidedBy}`,
          '',
          `# ${draft.title}`,
          '',
          draft.content.slice(0, 12_000),
        ].join('\n'),
      },
    ],
    { json: true },
  );
  const json = extractJsonObject(raw);
  const parsed = LlmReviewSchema.safeParse(json);
  if (!parsed.success) {
    return { accept: false, reason: 'llm_review_unparseable' };
  }
  return {
    accept: parsed.data.accept,
    reason:
      parsed.data.reason?.trim() ||
      (parsed.data.accept ? 'llm_accepted' : 'llm_rejected'),
  };
}

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1)) as unknown;
      } catch {
        return null;
      }
    }
    return null;
  }
}

/** Narrow helper for call sites that already hold a KnowledgeAsset. */
export function pendingMineDraftAsset(asset: KnowledgeAsset): boolean {
  return isPendingAutoDraft(asset);
}
