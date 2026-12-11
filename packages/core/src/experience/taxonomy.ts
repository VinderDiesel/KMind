import { promises as fs } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import {
  EXPERIENCE_TAXONOMY_VERSION,
  ExperienceTaxonomySchema,
  GENERAL_INDUSTRY_ID,
  KMindError,
  type ExperienceIndustry,
  type ExperienceLanguage,
  type ExperienceTaxonomy,
} from '@kmind/shared';
import type { Vault } from '../storage/vault.js';

export const TAXONOMY_FILENAME = 'taxonomy.yaml';

/**
 * Absolute path to taxonomy.yaml under a vault.
 */
export function taxonomyPath(vault: Vault): string {
  return path.join(vault.root, TAXONOMY_FILENAME);
}

/**
 * Empty taxonomy (no languages yet; industries added with each language).
 */
export function emptyTaxonomy(): ExperienceTaxonomy {
  return ExperienceTaxonomySchema.parse({
    version: EXPERIENCE_TAXONOMY_VERSION,
    languages: [],
  });
}

/**
 * Load taxonomy or return empty default when missing.
 */
export async function loadTaxonomy(
  vault: Vault,
): Promise<ExperienceTaxonomy> {
  const file = taxonomyPath(vault);
  try {
    const raw = await fs.readFile(file, 'utf8');
    return ExperienceTaxonomySchema.parse(YAML.parse(raw));
  } catch (cause) {
    if (isNotFound(cause)) return emptyTaxonomy();
    throw new KMindError('Failed to read taxonomy.yaml', {
      category: 'CONFIG_ERROR',
      severity: 'high',
      retryable: false,
      suggestion: 'Fix YAML or run `kmind experience init`',
      cause,
    });
  }
}

/**
 * Persist taxonomy atomically.
 */
export async function saveTaxonomy(
  vault: Vault,
  taxonomy: ExperienceTaxonomy,
): Promise<void> {
  const parsed = ExperienceTaxonomySchema.parse(taxonomy);
  const file = taxonomyPath(vault);
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, YAML.stringify(parsed), 'utf8');
  await fs.rename(tmp, file);
}

/**
 * Ensure taxonomy.yaml exists (idempotent).
 */
export async function ensureTaxonomy(vault: Vault): Promise<ExperienceTaxonomy> {
  const file = taxonomyPath(vault);
  try {
    await fs.access(file);
    return loadTaxonomy(vault);
  } catch {
    const empty = emptyTaxonomy();
    await saveTaxonomy(vault, empty);
    return empty;
  }
}

/**
 * Add a language (idempotent). Always seeds built-in `general` industry.
 */
export async function addLanguage(
  vault: Vault,
  id: string,
  label?: string,
): Promise<ExperienceTaxonomy> {
  const taxonomy = await loadTaxonomy(vault);
  const existing = taxonomy.languages.find((l) => l.id === id);
  if (existing) return taxonomy;

  const language: ExperienceLanguage = {
    id,
    label: label?.trim() || id,
    industries: [{ id: GENERAL_INDUSTRY_ID, label: '通用' }],
  };
  taxonomy.languages.push(language);
  taxonomy.languages.sort((a, b) => a.id.localeCompare(b.id));
  await saveTaxonomy(vault, taxonomy);
  return taxonomy;
}

/**
 * Add an industry under a language (creates language with general if missing).
 */
export async function addIndustry(
  vault: Vault,
  languageId: string,
  industryId: string,
  label?: string,
): Promise<ExperienceTaxonomy> {
  let taxonomy = await loadTaxonomy(vault);
  let language = taxonomy.languages.find((l) => l.id === languageId);
  if (!language) {
    taxonomy = await addLanguage(vault, languageId);
    language = taxonomy.languages.find((l) => l.id === languageId)!;
  }

  const existing = language.industries.find((i) => i.id === industryId);
  if (existing) return taxonomy;

  const industry: ExperienceIndustry = {
    id: industryId,
    label: label?.trim() || industryId,
  };
  language.industries.push(industry);
  language.industries.sort((a, b) => a.id.localeCompare(b.id));
  ensureGeneralIndustry(language);
  await saveTaxonomy(vault, taxonomy);
  return taxonomy;
}

/**
 * Resolve language + industry, auto-creating missing entries (`general` always present).
 */
export async function ensureLanguageIndustry(
  vault: Vault,
  languageId: string,
  industryId: string = GENERAL_INDUSTRY_ID,
): Promise<{ taxonomy: ExperienceTaxonomy; language: ExperienceLanguage; industry: ExperienceIndustry }> {
  let taxonomy = await addLanguage(vault, languageId);
  taxonomy = await addIndustry(vault, languageId, industryId);
  const language = taxonomy.languages.find((l) => l.id === languageId)!;
  ensureGeneralIndustry(language);
  if (industryId !== GENERAL_INDUSTRY_ID) {
    await saveTaxonomy(vault, taxonomy);
  }
  const industry = language.industries.find((i) => i.id === industryId);
  if (!industry) {
    throw new KMindError(`Industry not found after ensure: ${industryId}`, {
      category: 'CONFIG_ERROR',
      severity: 'high',
      retryable: false,
      suggestion: 'Retry add-industry',
    });
  }
  return { taxonomy, language, industry };
}

function ensureGeneralIndustry(language: ExperienceLanguage): void {
  if (!language.industries.some((i) => i.id === GENERAL_INDUSTRY_ID)) {
    language.industries.unshift({ id: GENERAL_INDUSTRY_ID, label: '通用' });
  }
}

function isNotFound(cause: unknown): boolean {
  return (
    typeof cause === 'object' &&
    cause !== null &&
    'code' in cause &&
    (cause as { code?: string }).code === 'ENOENT'
  );
}
