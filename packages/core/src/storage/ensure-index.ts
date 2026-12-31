import { resolveVaultEmbedder } from '../embedding/resolve.js';
import { MarkdownStore } from './markdown-store.js';
import { SqliteStore } from './sqlite-store.js';
import type { Vault } from './vault.js';

/**
 * Rebuild the SQLite index once when Markdown exists but the index is empty.
 * Leaves a populated index untouched so MCP startup does not full-reindex.
 */
export async function ensureVaultIndex(
  vault: Vault,
  store: SqliteStore,
): Promise<{ rebuilt: boolean; assetCount: number }> {
  const assetCount = await store.countAssets();
  if (assetCount > 0) {
    return { rebuilt: false, assetCount };
  }

  const md = new MarkdownStore(vault.knowledgeDir);
  let files: string[] = [];
  try {
    files = await md.list();
  } catch {
    files = [];
  }
  if (files.length === 0) {
    return { rebuilt: false, assetCount: 0 };
  }

  const embedder = await resolveVaultEmbedder(vault);
  const result = await store.rebuildFromMarkdown(vault.knowledgeDir, {
    embedder,
  });
  return { rebuilt: true, assetCount: result.assetCount };
}
