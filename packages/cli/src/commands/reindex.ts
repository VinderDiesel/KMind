import { resolveVaultEmbedder } from '@kmind/core';
import type { AppContext } from '../context.js';
import { success } from '../exit.js';

/**
 * Rebuild SQLite index from Markdown knowledge assets.
 * Also backfills metadata.codeAnchors from body ## 代码锚点 / path:line and
 * re-embeds vectors with `config.embedding` (unchanged cards reuse vectors).
 */
export async function cmdReindex(
  ctx: AppContext,
  options: { noVectors?: boolean } = {},
): Promise<void> {
  const embedder = options.noVectors ? null : await resolveVaultEmbedder(ctx.vault);
  const result = await ctx.store.rebuildFromMarkdown(ctx.vault.knowledgeDir, { embedder });
  success(
    {
      reindexed: true,
      assetCount: result.assetCount,
      vectors: result.vectors,
      note: 'codeAnchors backfilled from body when missing',
    },
    ctx.json,
  );
}
