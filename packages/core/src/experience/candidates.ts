import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  EXPERIENCE_CANDIDATE_VERSION,
  ExperienceCandidateSchema,
  GENERAL_INDUSTRY_ID,
  KMindError,
  type ExperienceCandidate,
  type KnowledgeType,
} from '@kmind/shared';
import type { Vault } from '../storage/vault.js';
import { ensureLanguageIndustry } from './taxonomy.js';

const CANDIDATES_DIRNAME = 'experience-candidates';

/**
 * Directory for experience candidates under vault audit/.
 */
export function experienceCandidatesDir(vault: Vault): string {
  return path.join(vault.auditDir, CANDIDATES_DIRNAME);
}

function candidatePath(vault: Vault, id: string): string {
  return path.join(experienceCandidatesDir(vault), `${id}.json`);
}

function newCandidateId(now = new Date()): string {
  const day = now.toISOString().slice(0, 10).replace(/-/g, '');
  const suffix = randomBytes(3).toString('hex');
  return `ec-${day}-${suffix}`;
}

export interface CreateExperienceCandidateInput {
  title: string;
  content: string;
  type: KnowledgeType;
  language: string;
  industry?: string;
  confidence?: number;
  sourceKind?: ExperienceCandidate['sourceKind'];
  sourceRef?: string;
  related?: string[];
  links?: ExperienceCandidate['links'];
  anchors?: ExperienceCandidate['anchors'];
  dedupHits?: ExperienceCandidate['dedupHits'];
  notes?: string;
}

/**
 * Stage a personal-experience candidate (audit only; never writes knowledge/).
 */
export async function createExperienceCandidate(
  vault: Vault,
  input: CreateExperienceCandidateInput,
): Promise<ExperienceCandidate> {
  const industry = input.industry?.trim() || GENERAL_INDUSTRY_ID;
  await ensureLanguageIndustry(vault, input.language, industry);

  const now = new Date().toISOString();
  const candidate = ExperienceCandidateSchema.parse({
    version: EXPERIENCE_CANDIDATE_VERSION,
    id: newCandidateId(),
    status: 'open',
    language: input.language,
    industry,
    title: input.title,
    type: input.type,
    content: input.content,
    confidence: input.confidence ?? 0.7,
    sourceKind: input.sourceKind ?? 'manual',
    sourceRef: input.sourceRef,
    related: input.related ?? [],
    links: input.links ?? [],
    anchors: input.anchors ?? [],
    dedupHits: input.dedupHits ?? [],
    createdAt: now,
    updatedAt: now,
    notes: input.notes,
  });

  await fs.mkdir(experienceCandidatesDir(vault), { recursive: true });
  await saveCandidate(vault, candidate);
  return candidate;
}

/**
 * Load one candidate by id.
 */
export async function loadExperienceCandidate(
  vault: Vault,
  id: string,
): Promise<ExperienceCandidate> {
  const file = candidatePath(vault, id);
  try {
    const raw = await fs.readFile(file, 'utf8');
    return ExperienceCandidateSchema.parse(JSON.parse(raw));
  } catch (cause) {
    throw new KMindError(`Experience candidate not found: ${id}`, {
      category: 'CONFIG_ERROR',
      severity: 'medium',
      retryable: false,
      suggestion: 'List with `kmind experience candidate list`',
      cause,
    });
  }
}

/**
 * Persist candidate JSON.
 */
export async function saveCandidate(
  vault: Vault,
  candidate: ExperienceCandidate,
): Promise<void> {
  const parsed = ExperienceCandidateSchema.parse(candidate);
  await fs.mkdir(experienceCandidatesDir(vault), { recursive: true });
  const file = candidatePath(vault, parsed.id);
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
  await fs.rename(tmp, file);
}

/**
 * List candidates, optionally filtered by status.
 */
export async function listExperienceCandidates(
  vault: Vault,
  options: { status?: ExperienceCandidate['status'] } = {},
): Promise<ExperienceCandidate[]> {
  const dir = experienceCandidatesDir(vault);
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch {
    return [];
  }
  const out: ExperienceCandidate[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    try {
      const raw = await fs.readFile(path.join(dir, name), 'utf8');
      const parsed = ExperienceCandidateSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) continue;
      if (options.status && parsed.data.status !== options.status) continue;
      out.push(parsed.data);
    } catch {
      /* skip corrupt */
    }
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * Update candidate status / resolution fields.
 */
export async function updateExperienceCandidate(
  vault: Vault,
  id: string,
  patch: Partial<
    Pick<
      ExperienceCandidate,
      | 'status'
      | 'title'
      | 'content'
      | 'type'
      | 'language'
      | 'industry'
      | 'confidence'
      | 'notes'
      | 'assetId'
      | 'related'
      | 'links'
      | 'anchors'
      | 'dedupHits'
    >
  >,
): Promise<ExperienceCandidate> {
  const current = await loadExperienceCandidate(vault, id);
  const now = new Date().toISOString();
  const next = ExperienceCandidateSchema.parse({
    ...current,
    ...patch,
    updatedAt: now,
    resolvedAt:
      patch.status && patch.status !== 'open'
        ? now
        : current.resolvedAt,
  });
  if (patch.language || patch.industry) {
    await ensureLanguageIndustry(vault, next.language, next.industry);
  }
  await saveCandidate(vault, next);
  return next;
}

/**
 * Stable digest of candidate ids for audit.
 */
export function digestCandidateIds(ids: string[]): string {
  return createHash('sha256')
    .update(ids.sort().join('|'))
    .digest('hex')
    .slice(0, 16);
}
