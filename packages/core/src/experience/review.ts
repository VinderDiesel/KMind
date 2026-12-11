import {
  GENERAL_INDUSTRY_ID,
  type ExperienceCandidate,
  type KnowledgeAsset,
  KMindError,
} from '@kmind/shared';
import type { Vault } from '../storage/vault.js';
import type { SqliteStore } from '../storage/sqlite-store.js';
import { MarkdownStore } from '../storage/markdown-store.js';
import {
  loadExperienceCandidate,
  updateExperienceCandidate,
} from './candidates.js';
import {
  capturePersonalExperience,
  type CapturePersonalExperienceDeps,
} from './capture.js';
import { maybeAutoPushAfterReview } from './sync.js';

export interface ReviewApproveResult {
  candidate: ExperienceCandidate;
  assetId?: string;
  asset?: KnowledgeAsset;
  sync?: { pushed: boolean; message: string };
}

/**
 * Approve an open candidate: capture into personal tree and mark approved.
 */
export async function approveExperienceCandidate(
  vault: Vault,
  deps: CapturePersonalExperienceDeps,
  candidateId: string,
  patch?: Partial<
    Pick<
      ExperienceCandidate,
      'title' | 'content' | 'type' | 'language' | 'industry' | 'related' | 'links' | 'anchors'
    >
  >,
): Promise<ReviewApproveResult> {
  let candidate = await loadExperienceCandidate(vault, candidateId);
  if (candidate.status !== 'open') {
    throw new KMindError(`Candidate not open: ${candidate.status}`, {
      category: 'CAPTURE_ERROR',
      severity: 'medium',
      retryable: false,
      suggestion: 'Only open candidates can be approved',
    });
  }
  if (patch) {
    candidate = await updateExperienceCandidate(vault, candidateId, patch);
  }

  const captured = await capturePersonalExperience(vault, deps, {
    content: candidate.content,
    title: candidate.title,
    type: candidate.type,
    language: candidate.language,
    industry: candidate.industry || GENERAL_INDUSTRY_ID,
    related: candidate.related,
    links: candidate.links,
    anchors: candidate.anchors,
    confidence: candidate.confidence,
    sourceKind: 'candidate',
  });

  const updated = await updateExperienceCandidate(vault, candidateId, {
    status: 'approved',
    assetId: captured.assetId,
  });

  const sync = await maybeAutoPushAfterReview(vault);

  return {
    candidate: updated,
    assetId: captured.assetId,
    asset: captured.asset,
    sync,
  };
}

/**
 * Reject an open candidate.
 */
export async function rejectExperienceCandidate(
  vault: Vault,
  candidateId: string,
  notes?: string,
): Promise<ExperienceCandidate> {
  const candidate = await loadExperienceCandidate(vault, candidateId);
  if (candidate.status !== 'open') {
    throw new KMindError(`Candidate not open: ${candidate.status}`, {
      category: 'CAPTURE_ERROR',
      severity: 'medium',
      retryable: false,
      suggestion: 'Only open candidates can be rejected',
    });
  }
  return updateExperienceCandidate(vault, candidateId, {
    status: 'rejected',
    notes: notes ?? candidate.notes,
  });
}

/**
 * Merge candidate into an existing asset (mark merged; optionally supersede via links on capture).
 */
export async function mergeExperienceCandidate(
  vault: Vault,
  deps: CapturePersonalExperienceDeps,
  candidateId: string,
  preferExistingId: string,
): Promise<ReviewApproveResult> {
  const candidate = await loadExperienceCandidate(vault, candidateId);
  if (candidate.status !== 'open') {
    throw new KMindError(`Candidate not open: ${candidate.status}`, {
      category: 'CAPTURE_ERROR',
      severity: 'medium',
      retryable: false,
      suggestion: 'Only open candidates can be merged',
    });
  }

  const existing = await deps.store.getAsset(preferExistingId);
  if (!existing) {
    throw new KMindError(`Existing asset not found: ${preferExistingId}`, {
      category: 'CAPTURE_ERROR',
      severity: 'medium',
      retryable: true,
      suggestion: 'Pass a valid asset id to merge into',
    });
  }

  const links = [
    ...(candidate.links ?? []),
    { id: preferExistingId, relation: 'supersedes' as const },
  ];

  const captured = await capturePersonalExperience(vault, deps, {
    content: candidate.content,
    title: candidate.title,
    type: candidate.type,
    language: candidate.language,
    industry: candidate.industry || GENERAL_INDUSTRY_ID,
    related: [...new Set([...(candidate.related ?? []), preferExistingId])],
    links,
    anchors: candidate.anchors,
    confidence: candidate.confidence,
    sourceKind: 'candidate',
  });

  const updated = await updateExperienceCandidate(vault, candidateId, {
    status: 'merged',
    assetId: captured.assetId,
    notes: `merged→${preferExistingId}`,
  });

  const sync = await maybeAutoPushAfterReview(vault);
  return {
    candidate: updated,
    assetId: captured.assetId,
    asset: captured.asset,
    sync,
  };
}

/**
 * Delete a candidate JSON (does not delete knowledge assets).
 */
export async function deleteExperienceCandidate(
  vault: Vault,
  candidateId: string,
): Promise<{ deleted: boolean }> {
  const { experienceCandidatesDir } = await import('./candidates.js');
  const path = await import('node:path');
  const fs = await import('node:fs/promises');
  const file = path.join(
    experienceCandidatesDir(vault),
    `${candidateId}.json`,
  );
  try {
    await fs.unlink(file);
    return { deleted: true };
  } catch {
    return { deleted: false };
  }
}

/**
 * Soft-delete (deprecate) a personal experience asset and remove its markdown.
 */
export async function deleteExperienceAsset(
  vault: Vault,
  store: SqliteStore,
  assetId: string,
): Promise<{ assetId: string; removed: boolean }> {
  const asset = await store.getAsset(assetId);
  if (!asset) {
    throw new KMindError(`Asset not found: ${assetId}`, {
      category: 'CAPTURE_ERROR',
      severity: 'medium',
      retryable: false,
      suggestion: 'Check id',
    });
  }
  const deprecated: KnowledgeAsset = {
    ...asset,
    status: 'deprecated',
    metadata: {
      ...asset.metadata,
      retiredAt: new Date().toISOString(),
    },
  };
  const md = new MarkdownStore(vault.knowledgeDir);
  await md.write(deprecated);
  await store.upsertAsset(deprecated);
  return { assetId, removed: false };
}
