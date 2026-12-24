import { ApplicabilitySchema, type KnowledgeAsset } from '@kmind/shared';
import { normalizeAnchorPath } from '../storage/sqlite-store.js';
import type { CodegraphClient } from '../codegraph/types.js';
import type { ExtraChannel } from './retrieve.js';
import type { SearchResult } from './types.js';

const MAX_FILES = 20;
const MAX_SYMBOLS = 20;
const MAX_DIFF_CHARS = 20_000;

export interface CodeContext {
  files: string[];
  symbols: string[];
}

/** Paths touched by a unified diff (`diff --git` / `+++ b/`). */
export function parseDiffPaths(diff: string): string[] {
  const text = diff.slice(0, MAX_DIFF_CHARS);
  const out: string[] = [];
  const add = (raw: string) => {
    const p = normalizeAnchorPath(raw.replace(/^b\//, ''));
    if (p && p !== '/dev/null' && !out.includes(p)) out.push(p);
  };
  for (const line of text.split('\n')) {
    const git = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
    if (git?.[2]) add(git[2]);
    const plus = /^\+\+\+ (?:b\/)?(.+)$/.exec(line);
    if (plus?.[1] && plus[1] !== '/dev/null') add(plus[1]);
  }
  return out.slice(0, MAX_FILES);
}

/** Normalize and cap caller-supplied code context. */
export function normalizeCodeContext(input: {
  files?: string[];
  symbols?: string[];
  diff?: string;
}): CodeContext {
  const files: string[] = [];
  for (const f of [...(input.files ?? []), ...(input.diff ? parseDiffPaths(input.diff) : [])]) {
    const n = normalizeAnchorPath(f).slice(0, 400);
    if (n && !files.includes(n)) files.push(n);
    if (files.length >= MAX_FILES) break;
  }
  const symbols: string[] = [];
  for (const s of input.symbols ?? []) {
    const n = s.trim().slice(0, 200);
    if (n && !symbols.includes(n)) symbols.push(n);
    if (symbols.length >= MAX_SYMBOLS) break;
  }
  return { files, symbols };
}

function fileMatches(anchor: string, file: string): boolean {
  return anchor === file || anchor.endsWith(`/${file}`) || file.endsWith(`/${anchor}`);
}

/**
 * Anchor channel: cards whose code anchors name the request files or symbols.
 * Symbol hits outrank file-only hits.
 */
export function anchorChannel(ctx: CodeContext): ExtraChannel {
  return async (store, q, fetchLimit) => {
    if (ctx.files.length === 0 && ctx.symbols.length === 0) return { list: null };
    const rows = await store.listAnchorRows();
    const scores = new Map<string, number>();
    const symbols = new Set(ctx.symbols.map((s) => s.toLowerCase()));
    for (const row of rows) {
      const fileHit = ctx.files.some((f) => fileMatches(row.file, f));
      const symbolHit = row.symbol !== '' && symbols.has(row.symbol);
      if (!fileHit && !symbolHit) continue;
      const add = (symbolHit ? 1 : 0) + (fileHit ? 0.6 : 0);
      scores.set(row.assetId, (scores.get(row.assetId) ?? 0) + add);
    }
    if (scores.size === 0) return { list: null };
    const assets = await store.getAssets([...scores.keys()]);
    const hits: SearchResult[] = [];
    for (const [id, score] of scores) {
      const asset = assets.get(id);
      if (!asset) continue;
      if (q.project && asset.project !== q.project) continue;
      if (q.type && asset.type !== q.type) continue;
      hits.push({ asset, score, matchedBy: ['anchor'] });
    }
    hits.sort((a, b) => b.score - a.score);
    return {
      list: { channel: 'anchor', weight: 1.2, hits: hits.slice(0, fetchLimit) },
    };
  };
}

function pathMatchesAny(file: string, patterns: string[]): boolean {
  return patterns.some((raw) => {
    const p = normalizeAnchorPath(raw);
    return p.length > 0 && (file === p || file.includes(p) || p.includes(file));
  });
}

/**
 * Drop cards whose applicability excludes the touched files, or whose
 * declared paths share nothing with them. Cards without applicability stay.
 */
export function filterByApplicability(
  hits: SearchResult[],
  files: string[],
): { hits: SearchResult[]; dropped: number } {
  if (files.length === 0) return { hits, dropped: 0 };
  const kept: SearchResult[] = [];
  let dropped = 0;
  for (const hit of hits) {
    if (applicabilityAllows(hit.asset, files)) kept.push(hit);
    else dropped += 1;
  }
  return { hits: kept, dropped };
}

/** True when the card's applicability does not contradict the touched files. */
export function applicabilityAllows(asset: KnowledgeAsset, files: string[]): boolean {
  const parsed = ApplicabilitySchema.safeParse(asset.metadata?.applicability);
  if (!parsed.success) return true;
  const app = parsed.data;
  if (app.excluded.length > 0 && files.some((f) => pathMatchesAny(f, app.excluded))) return false;
  if (app.paths.length > 0 && !files.some((f) => pathMatchesAny(f, app.paths))) return false;
  return true;
}

/**
 * One-hop Codegraph expansion: callers of the requested symbols join the
 * symbol set so cards anchored on callers are recalled too. Unavailable
 * Codegraph is a hint, not an error.
 */
export async function expandSymbolsWithCallers(
  ctx: CodeContext,
  client: CodegraphClient | undefined,
  projectPath: string | undefined,
): Promise<{ ctx: CodeContext; hint?: string }> {
  if (!client || !projectPath || ctx.symbols.length === 0) return { ctx };
  try {
    if (!(await client.isAvailable(projectPath))) {
      return { ctx, hint: 'codegraph_unavailable: caller expansion skipped' };
    }
    const symbols = [...ctx.symbols];
    for (const symbol of ctx.symbols.slice(0, 5)) {
      const callers = await client.listCallers({
        projectPath,
        symbol,
        limit: 8,
      });
      for (const c of callers) {
        if (c.name && !symbols.includes(c.name) && symbols.length < MAX_SYMBOLS) {
          symbols.push(c.name);
        }
      }
    }
    return { ctx: { ...ctx, symbols } };
  } catch {
    return { ctx, hint: 'codegraph_expand_failed' };
  }
}
