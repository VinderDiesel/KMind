import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createVault } from '../storage/vault.js';
import {
  addIndustry,
  addLanguage,
  ensureLanguageIndustry,
  ensureTaxonomy,
  loadTaxonomy,
} from './taxonomy.js';
import { GENERAL_INDUSTRY_ID } from '@kmind/shared';

describe('experience taxonomy', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-taxonomy-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('given new vault when ensureTaxonomy then writes empty languages', async () => {
    const vault = createVault(dir);
    await vault.init();
    const taxonomy = await ensureTaxonomy(vault);
    expect(taxonomy.version).toBe('1');
    expect(taxonomy.languages).toEqual([]);
  });

  it('given addLanguage when called then seeds general industry', async () => {
    const vault = createVault(dir);
    await vault.init();
    await addLanguage(vault, 'typescript', 'TypeScript');
    const taxonomy = await loadTaxonomy(vault);
    const lang = taxonomy.languages.find((l) => l.id === 'typescript');
    expect(lang?.label).toBe('TypeScript');
    expect(lang?.industries.some((i) => i.id === GENERAL_INDUSTRY_ID)).toBe(
      true,
    );
  });

  it('given addIndustry when new id then appends under language', async () => {
    const vault = createVault(dir);
    await vault.init();
    await ensureLanguageIndustry(vault, 'python', 'data-engineering');
    const taxonomy = await loadTaxonomy(vault);
    const lang = taxonomy.languages.find((l) => l.id === 'python');
    expect(lang?.industries.map((i) => i.id).sort()).toEqual(
      ['data-engineering', GENERAL_INDUSTRY_ID].sort(),
    );
  });

  it('given addIndustry twice when same id then idempotent', async () => {
    const vault = createVault(dir);
    await vault.init();
    await addLanguage(vault, 'go');
    await addIndustry(vault, 'go', 'fintech', '金融');
    await addIndustry(vault, 'go', 'fintech', '金融科技');
    const taxonomy = await loadTaxonomy(vault);
    const lang = taxonomy.languages.find((l) => l.id === 'go');
    expect(lang?.industries.filter((i) => i.id === 'fintech')).toHaveLength(1);
    expect(lang?.industries.find((i) => i.id === 'fintech')?.label).toBe('金融');
  });
});
