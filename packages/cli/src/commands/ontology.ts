import { syncBuiltinOntology } from '@kmind/core';
import type { AppContext } from '../context.js';
import { success } from '../exit.js';

/**
 * `kmind ontology sync` — top up builtin classes / type enum values in the
 * vault ontology (idempotent; fixes ontology-drift after a new builtin type).
 */
export async function cmdOntologySync(ctx: AppContext): Promise<void> {
  const result = await syncBuiltinOntology(ctx.vault.ontologyDir);
  success(
    {
      ok: true,
      ontologyDir: ctx.vault.ontologyDir,
      ...result,
      message: result.updated
        ? `Ontology synced (classes: ${result.added.length}, type values: ${result.addedTypeValues.length}).`
        : 'Ontology already up to date.',
    },
    ctx.json,
  );
}
