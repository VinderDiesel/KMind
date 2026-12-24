import {
  inventoryProjectContent,
  loadFeatureTreeInventory,
} from '@kmind/core';
import { KMindError } from '@kmind/shared';
import type { AppContext } from '../context.js';
import { fail, success } from '../exit.js';

/**
 * Read-only content inventory: contract, duplicates, case chain, tree gaps.
 */
export async function cmdInventory(
  ctx: AppContext,
  options: { project: string },
): Promise<void> {
  const project = options.project.trim();
  if (!project || project === 'global') {
    fail(
      new KMindError('inventory: 必须传明确 --project（禁止缺省/global）', {
        category: 'GRAPH_ERROR',
        severity: 'medium',
        retryable: true,
        suggestion: '例如 --project kmind',
      }),
      ctx.json,
    );
  }
  const assets = await ctx.store.queryAssets({ limit: 100_000 });
  const featureTree = await loadFeatureTreeInventory(ctx.vault.root);
  const report = inventoryProjectContent(assets, { project, featureTree });
  success(report, ctx.json);
}
