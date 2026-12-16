import { promises as fs } from 'node:fs';
import path from 'node:path';
import type {
  AssetLink,
  CodeAnchor,
  KnowledgeType,
} from '@kmind/shared';
import {
  AssetLinkSchema,
  CodeAnchorSchema,
  KnowledgeAssetIdPattern,
  KnowledgeTypeIdSchema,
} from '@kmind/shared';
import type { RawCandidate } from './classifier.js';
import { sanitizeTitle } from './title.js';

interface RawLine {
  content?: string;
  role?: string;
  title?: string;
  type?: string;
  project?: string;
  language?: string;
  industry?: string;
  metadata?: Record<string, unknown>;
  anchors?: unknown;
  related?: unknown;
  links?: unknown;
  context?: {
    problem?: string;
    alternatives?: string[];
    decision?: string;
    rationale?: string;
    tradeOffs?: string[];
    outcome?: string;
  };
}

/**
 * Capture stage: lists raw files and turns raw files into compile candidates.
 * Session collection itself is descriptor-driven (see `ingestAllSessions` in
 * the ingest engine, invoked from the compile pipeline under capture.autoCapture).
 */
export class CaptureStage {
  constructor(private readonly rawDir: string) {}

  /**
   * List existing raw JSONL/MD files under raw/.
   */
  async listRawFiles(): Promise<string[]> {
    const results: string[] = [];
    await walk(this.rawDir, results);
    return results;
  }

  /**
   * Parse a raw JSONL/MD file into a compile candidate.
   * Manual captures may carry title/type/project/context on the JSON line.
   */
  async readRawAsCandidate(absPath: string): Promise<RawCandidate> {
    const content = await fs.readFile(absPath, 'utf8');
    const relativePath = path.relative(this.rawDir, absPath);
    const lines = content
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l) as RawLine;
        } catch {
          return { content: l } as RawLine;
        }
      });

    const meta = lines.find((l) => l.title || l.type || l.project) ?? lines[0] ?? {};
    const text = lines
      .map((l) => l.content ?? '')
      .join('\n')
      .trim();

    const headingTitle = extractMarkdownTitle(text);
    const rawTitle =
      (typeof meta.title === 'string' && meta.title.trim()) ||
      headingTitle ||
      path.basename(absPath, path.extname(absPath));
    const title = sanitizeTitle(rawTitle);

    const typeHint = parseTypeHint(meta.type) ?? parseTypeFromFooter(text);
    const body = stripCaptureChrome(text, title);

    return {
      title,
      content: body || text,
      rawPath: relativePath,
      typeHint,
      projectHint:
        typeof meta.project === 'string' && meta.project.trim()
          ? meta.project.trim()
          : undefined,
      contextHint: meta.context,
      anchorsHint: parseAnchorsHint(meta.anchors),
      relatedHint: parseRelatedHint(meta.related),
      linksHint: parseLinksHint(meta.links),
      metadataHint: parseMetadataHint(meta),
    };
  }
}

function parseMetadataHint(meta: RawLine): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  if (meta.metadata && typeof meta.metadata === 'object' && !Array.isArray(meta.metadata)) {
    Object.assign(out, meta.metadata as Record<string, unknown>);
  }
  if (typeof meta.language === 'string' && meta.language.trim()) {
    out.language = meta.language.trim();
  }
  if (typeof meta.industry === 'string' && meta.industry.trim()) {
    out.industry = meta.industry.trim();
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseLinksHint(raw: unknown): AssetLink[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: AssetLink[] = [];
  for (const item of raw) {
    const parsed = AssetLinkSchema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
  }
  return out.length > 0 ? out : undefined;
}

function parseRelatedHint(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const ids = raw
    .filter((x): x is string => typeof x === 'string')
    .map((x) => x.trim())
    .filter((x) => KnowledgeAssetIdPattern.test(x));
  return ids.length > 0 ? [...new Set(ids)] : undefined;
}

function parseAnchorsHint(raw: unknown): CodeAnchor[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: CodeAnchor[] = [];
  for (const item of raw) {
    const parsed = CodeAnchorSchema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
  }
  return out.length > 0 ? out : undefined;
}

/**
 * Remove duplicated `# title` header and trailing `type:` / `project:` footers.
 */
export function stripCaptureChrome(text: string, title: string): string {
  let out = text.trim();
  const heading = new RegExp(`^#\\s*${escapeRegExp(title)}\\s*\\n+`, 'i');
  out = out.replace(heading, '');
  // Drop legacy footers that older captures appended to content.
  out = out.replace(/(?:\n|^)\s*type:\s*[\w-]+\s*/gi, '\n');
  out = out.replace(/(?:\n|^)\s*project:\s*\S+\s*/gi, '\n');
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

function extractMarkdownTitle(text: string): string | undefined {
  const m = /^#\s+(.+)$/m.exec(text);
  return m?.[1]?.trim();
}

function parseTypeHint(raw: unknown): KnowledgeType | undefined {
  if (typeof raw !== 'string') return undefined;
  const parsed = KnowledgeTypeIdSchema.safeParse(raw.trim());
  return parsed.success ? parsed.data : undefined;
}

function parseTypeFromFooter(text: string): KnowledgeType | undefined {
  const m = /\ntype:\s*([\w-]+)\s*$/i.exec(text);
  return m ? parseTypeHint(m[1]) : undefined;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function walk(dir: string, out: string[]): Promise<void> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    // Skip private / archive folders under raw/
    if (entry.name.startsWith('_') || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walk(full, out);
    } else if (entry.name.endsWith('.jsonl') || entry.name.endsWith('.md')) {
      out.push(full);
    }
  }
}
