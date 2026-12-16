import YAML from 'yaml';
import { OntologySchema, type Ontology } from '@kmind/shared';
import { DEFAULT_ONTOLOGY } from './default-ontology.js';
import { loadOntology, saveOntology } from './ontology-loader.js';

export interface SyncOntologyResult {
  /** Builtin classes added to the vault ontology. */
  added: string[];
  /** True when the ontology file was rewritten. */
  updated: boolean;
  /** Type enum values appended to KnowledgeAsset.type. */
  addedTypeValues: string[];
}

/**
 * Top up a vault ontology with builtin classes / type enum values.
 * Idempotent and additive only — user classes and relations are never removed.
 */
export async function syncBuiltinOntology(
  ontologyDir: string,
): Promise<SyncOntologyResult> {
  const builtin = OntologySchema.parse(YAML.parse(DEFAULT_ONTOLOGY));
  const current = await loadOntology(ontologyDir);
  const added: string[] = [];
  const addedTypeValues: string[] = [];

  for (const [name, def] of Object.entries(builtin.classes)) {
    if (!current.classes[name]) {
      current.classes[name] = def;
      added.push(name);
    }
  }

  const merged = appendTypeEnumValues(current, builtin, addedTypeValues);
  const updated = added.length > 0 || addedTypeValues.length > 0;
  if (updated) {
    await saveOntology(ontologyDir, merged);
  }
  return { added, updated, addedTypeValues };
}

/**
 * Append missing builtin type enum values to KnowledgeAsset.type without
 * touching existing values (user-defined types stay valid).
 */
function appendTypeEnumValues(
  current: Ontology,
  builtin: Ontology,
  addedTypeValues: string[],
): Ontology {
  const builtinValues =
    builtin.classes.KnowledgeAsset?.properties?.type?.values ?? [];
  const base = current.classes.KnowledgeAsset?.properties?.type;
  if (!base || builtinValues.length === 0) return current;
  const existing = base.values ?? [];
  const missing = builtinValues.filter((v) => !existing.includes(v));
  if (missing.length === 0) return current;
  addedTypeValues.push(...missing);
  return {
    ...current,
    classes: {
      ...current.classes,
      KnowledgeAsset: {
        ...current.classes.KnowledgeAsset!,
        properties: {
          ...current.classes.KnowledgeAsset!.properties,
          type: { ...base, values: [...existing, ...missing] },
        },
      },
    },
  };
}
