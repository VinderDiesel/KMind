import type { KnowledgeAsset } from '@kmind/shared';
import { extractCodeAnchors, readCodeAnchors } from '../compiler/code-anchors.js';

/** Entity kinds extracted from cards (ontology `Entity` subtypes). */
export type EntityKind =
  | 'file'
  | 'symbol'
  | 'config_key'
  | 'command'
  | 'constant'
  | 'concept'
  | 'term';

export interface ExtractedEntity {
  id: string;
  name: string;
  type: EntityKind;
}

const CODE_EXT =
  /\.(ts|tsx|js|jsx|mjs|cjs|json|ya?ml|md|sql|py|go|rs|java|kt|sh|toml|css|scss|html|vue|svelte)$/i;
const BACKTICK = /`([^`\n]{2,120})`/g;
const MAX_ENTITIES = 64;

/** Normalize an entity name into its stable id. */
export function entityId(type: EntityKind, name: string): string {
  return `${type}:${normalizeEntityName(type, name)}`;
}

/** Lowercase + trim; paths drop a leading `./`. */
export function normalizeEntityName(type: EntityKind, name: string): string {
  let n = name.trim();
  if (type === 'file') n = n.replace(/^\.\//, '').replace(/\\/g, '/');
  if (type === 'symbol') n = n.replace(/\(\)$/, '');
  return n.toLowerCase();
}

/**
 * Classify one backtick span (or query token) into an entity kind, or null
 * when it is prose / too generic to be an entity.
 */
export function classifySpan(span: string): EntityKind | null {
  const s = span.trim();
  if (s.length < 2 || s.length > 120) return null;
  if (/^(kmind|pnpm|npm|git|node|npx|codegraph|ollama)\s+\S+/.test(s)) return 'command';
  if (/\s/.test(s)) {
    return /[\p{Script=Han}]/u.test(s) && s.length <= 30 ? 'term' : null;
  }
  if (CODE_EXT.test(s) || (s.includes('/') && /^[\w.@/-]+$/.test(s))) return 'file';
  if (/^[A-Z][A-Z0-9_]{2,}$/.test(s)) return 'constant';
  if (/^[a-z][a-zA-Z0-9]*(\.[a-zA-Z][a-zA-Z0-9]*)+$/.test(s)) return 'config_key';
  if (/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)?(\(\))?$/.test(s)) {
    const core = s.replace(/\(\)$/, '');
    const identifierLike =
      /[a-z][A-Z]/.test(core) || core.includes('_') || core.includes('.') || s.endsWith('()');
    return identifierLike || core.length >= 6 ? 'symbol' : null;
  }
  if (/^[\p{Script=Han}]{2,12}$/u.test(s)) return 'term';
  return null;
}

/**
 * Deterministic entity extraction: code anchors, backtick spans (files,
 * symbols, config keys, commands, constants, terms), concept-card titles and
 * any LLM-curated `metadata.entities`.
 */
export function extractEntities(
  asset: Pick<KnowledgeAsset, 'title' | 'body' | 'type' | 'metadata'>,
): ExtractedEntity[] {
  const byId = new Map<string, ExtractedEntity>();
  const add = (type: EntityKind, rawName: string): void => {
    const name = rawName.trim();
    if (!name || byId.size >= MAX_ENTITIES) return;
    const id = entityId(type, name);
    if (!byId.has(id)) byId.set(id, { id, name, type });
  };

  const anchors = readCodeAnchors(asset.metadata);
  for (const a of anchors.length > 0 ? anchors : extractCodeAnchors(asset.body)) {
    add('file', a.file);
    if (a.symbol) add('symbol', a.symbol);
  }

  if (asset.type === 'concept') add('concept', asset.title);

  const curated = asset.metadata?.entities;
  if (Array.isArray(curated)) {
    for (const item of curated) {
      if (!item || typeof item !== 'object') continue;
      const o = item as Record<string, unknown>;
      if (typeof o.name !== 'string') continue;
      const kind = isEntityKind(o.type) ? o.type : classifySpan(o.name) ?? 'term';
      add(kind, o.name);
    }
  }

  for (const text of [asset.title, asset.body]) {
    BACKTICK.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = BACKTICK.exec(text ?? '')) !== null) {
      const span = m[1]!.trim();
      const kind = classifySpan(span);
      if (!kind) continue;
      add(kind, kind === 'command' ? span.split(/\s+/).slice(0, 2).join(' ') : span);
    }
  }
  return [...byId.values()];
}

const ENTITY_KINDS: ReadonlySet<string> = new Set([
  'file',
  'symbol',
  'config_key',
  'command',
  'constant',
  'concept',
  'term',
]);

function isEntityKind(v: unknown): v is EntityKind {
  return typeof v === 'string' && ENTITY_KINDS.has(v);
}
