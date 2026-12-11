import { describe, expect, it } from 'vitest';
import {
  ExperienceCandidateSchema,
  ExperienceTaxonomySchema,
  GENERAL_INDUSTRY_ID,
  PERSONAL_EXPERIENCE_PROJECT,
  TaxonomyIdSchema,
} from './experience.schema.js';
import { KMindConfigSchema } from './config.schema.js';

describe('experience schemas', () => {
  it('given taxonomy with empty languages when parse then ok', () => {
    const parsed = ExperienceTaxonomySchema.parse({
      version: '1',
      languages: [],
    });
    expect(parsed.languages).toEqual([]);
  });

  it('given language without industries when parse then defaults general', () => {
    const parsed = ExperienceTaxonomySchema.parse({
      version: '1',
      languages: [{ id: 'rust', label: 'Rust' }],
    });
    expect(parsed.languages[0]?.industries[0]?.id).toBe(GENERAL_INDUSTRY_ID);
  });

  it('given candidate when parse then requires language', () => {
    const parsed = ExperienceCandidateSchema.parse({
      version: '1',
      id: 'ec-1',
      language: 'typescript',
      title: 't',
      type: 'pitfall',
      content: 'body',
      createdAt: '2026-12-09T00:00:00.000Z',
      updatedAt: '2026-12-09T00:00:00.000Z',
    });
    expect(parsed.industry).toBe(GENERAL_INDUSTRY_ID);
    expect(parsed.status).toBe('open');
  });

  it('given bad taxonomy id when parse then fails', () => {
    expect(TaxonomyIdSchema.safeParse('TypeScript').success).toBe(false);
    expect(TaxonomyIdSchema.safeParse('typescript').success).toBe(true);
  });

  it('given config when parse then experience defaults present', () => {
    const cfg = KMindConfigSchema.parse({
      version: '0.1.0',
      vaultPath: '/tmp/x',
    });
    expect(cfg.experience.enabled).toBe(true);
    expect(cfg.experience.autoReview.enabled).toBe(false);
    expect(cfg.experience.sync.enabled).toBe(false);
    expect(cfg.experience.sync.conflictPolicy).toBe('skip');
    expect(PERSONAL_EXPERIENCE_PROJECT).toBe('personal');
  });
});
