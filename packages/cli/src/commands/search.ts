import type { KnowledgeType } from '@kmind/shared';
import type { SearchScope } from '@kmind/core';
import {
  resolveScopeContext,
  type AppContext,
} from '../context.js';
import { success } from '../exit.js';
import { id, muted, score, title, vaultTag } from '../style.js';

/**
 * Hybrid search (default: project + personal dual-vault).
 */
export async function cmdSearch(
  ctx: AppContext,
  query: string,
  options: {
    type?: string;
    limit?: number;
    project?: string;
    includeStale?: boolean;
    asOf?: string;
    scope?: SearchScope;
    noExperience?: boolean;
    vault?: string;
  },
): Promise<void> {
  const scoped = await resolveScopeContext({
    vault: options.vault,
    json: ctx.json,
    scope: options.scope,
    noExperience: options.noExperience,
  });
  const results = await scoped.engine.search({
    query,
    type: options.type as KnowledgeType | undefined,
    project: options.project,
    limit: options.limit ?? 10,
    includeStale: options.includeStale,
    asOf: options.asOf,
    source: 'cli',
    ...(options.scope ? { scope: options.scope } : {}),
  } as Parameters<typeof scoped.engine.search>[0]);

  if (ctx.json) {
    success(
      results.map((r) => ({
        ...r,
        vault: r.vault,
        vaultRoot: r.vaultRoot,
      })),
      true,
    );
    return;
  }
  if (results.length === 0) {
    process.stdout.write(`${muted('No results.')}\n`);
    if (!scoped.personalVaultAvailable && scoped.scope !== 'project') {
      process.stdout.write(`${muted('(personal vault unavailable)')}\n`);
    }
    return;
  }
  for (const r of results) {
    const tag = vaultTag(r.vault);
    const stale = r.stale ? ` ${muted('stale')}` : '';
    const matched = muted(`(${r.matchedBy.join(',')})`);
    process.stdout.write(
      `${tag} ${score(r.score)} ${id(r.asset.id)} ${title(r.asset.title)} ${matched}${stale}\n`,
    );
  }
}
