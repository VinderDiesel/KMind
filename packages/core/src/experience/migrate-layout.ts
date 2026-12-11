import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  GENERAL_INDUSTRY_ID,
  PERSONAL_EXPERIENCE_PROJECT,
  type KnowledgeAsset,
} from '@kmind/shared';
import type { Vault } from '../storage/vault.js';
import { MarkdownStore } from '../storage/markdown-store.js';
import type { SqliteStore } from '../storage/sqlite-store.js';
import { ensureLanguageIndustry } from './taxonomy.js';

export interface MigrateLayoutResult {
  moved: number;
  skipped: number;
  warnings: string[];
}

/**
 * Move flat personal cards into knowledge/{language}/{industry}/ trees.
 * Missing metadata falls back to general/general after ensuring taxonomy.
 */
export async function migratePersonalExperienceLayout(
  vault: Vault,
  store: SqliteStore,
): Promise<MigrateLayoutResult> {
  const md = new MarkdownStore(vault.knowledgeDir);
  const files = await md.list();
  let moved = 0;
  let skipped = 0;
  const warnings: string[] = [];

  for (const filePath of files) {
    let asset: KnowledgeAsset;
    try {
      asset = await md.readFile(filePath);
    } catch {
      warnings.push(`unreadable: ${path.basename(filePath)}`);
      skipped += 1;
      continue;
    }

    if (asset.project !== PERSONAL_EXPERIENCE_PROJECT) {
      skipped += 1;
      continue;
    }

    const language =
      typeof asset.metadata.language === 'string' && asset.metadata.language
        ? asset.metadata.language
        : 'general';
    const industry =
      typeof asset.metadata.industry === 'string' && asset.metadata.industry
        ? asset.metadata.industry
        : GENERAL_INDUSTRY_ID;

    await ensureLanguageIndustry(vault, language, industry);
    const patched: KnowledgeAsset = {
      ...asset,
      metadata: {
        ...asset.metadata,
        language,
        industry,
      },
      tags: [
        ...new Set([
          ...(asset.tags ?? []),
          `lang:${language}`,
          `industry:${industry}`,
        ]),
      ],
    };

    const dest = md.pathFor(asset.id, { language, industry });
    if (path.resolve(filePath) === path.resolve(dest)) {
      skipped += 1;
      continue;
    }

    await md.write(patched);
    await store.upsertAsset(patched);
    if (path.resolve(filePath) !== path.resolve(dest)) {
      try {
        await fs.access(filePath);
        // write() already unlinks old path when relocating
      } catch {
        /* already moved */
      }
    }
    moved += 1;
  }

  return { moved, skipped, warnings };
}
