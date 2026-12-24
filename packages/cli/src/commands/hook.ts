import type { AppContext } from '../context.js';
import { createPipeline } from '@kmind/core';
import { success } from '../exit.js';

/**
 * Lifecycle hook entry — triggers incremental compile.
 * Sessions stay in raw/ unless double-locked (config + KMIND_COMPILE_SESSIONS=1).
 */
export async function cmdHook(
  ctx: AppContext,
  event: string,
  query?: string,
): Promise<void> {
  if (event === 'prompt-context') {
    const q = (query ?? '').trim().slice(0, 500);
    if (!q) {
      success({ event, pack: null, hint: 'prompt-context needs --query' }, ctx.json);
      return;
    }
    const { createQueryEngine } = await import('@kmind/core');
    const engine = createQueryEngine(ctx.vault, ctx.store);
    const pack = await engine.pack({
      query: q,
      detail: 'brief',
      source: 'hook',
      auditLog: false,
    });
    if (ctx.json) {
      success({ event, pack }, true);
      return;
    }
    const lines = [
      pack.focus ? `focus ${pack.focus.id} ${pack.focus.title}` : 'focus none',
      ...(pack.facets ?? []).flatMap((f) =>
        f.items.map((i) => `${f.type} ${i.id} ${i.title}`),
      ),
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
    return;
  }
  const pipeline = createPipeline(ctx.vault, {
    sqlite: ctx.store,
    registry: ctx.registry,
    evolver: ctx.evolver,
    assetTypes: ctx.assetTypes,
  });
  const result = await pipeline.run({ incremental: true });
  success({ event, compile: result }, ctx.json);
}
