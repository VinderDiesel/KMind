import { promises as fs } from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import {
  KnowledgeAssetSchema,
  PERSONAL_EXPERIENCE_PROJECT,
  TaxonomyIdSchema,
  type KnowledgeAsset,
  KMindError,
} from '@kmind/shared';

export interface KnowledgeLocation {
  language: string;
  industry: string;
}

/**
 * Read/write knowledge assets as Markdown with YAML frontmatter.
 * Personal experience cards live under `knowledge/{language}/{industry}/{id}.md`.
 * Other assets stay flat under `knowledge/{id}.md` (legacy / project vault).
 */
export class MarkdownStore {
  constructor(private readonly knowledgeDir: string) {}

  /**
   * Absolute path for an asset id (optional language/industry tree).
   */
  pathFor(id: string, location?: KnowledgeLocation): string {
    if (location) {
      const language = assertTaxonomySegment(location.language);
      const industry = assertTaxonomySegment(location.industry);
      return path.join(this.knowledgeDir, language, industry, `${id}.md`);
    }
    return path.join(this.knowledgeDir, `${id}.md`);
  }

  /**
   * Write a knowledge asset to Markdown.
   */
  async write(asset: KnowledgeAsset): Promise<string> {
    const parsed = KnowledgeAssetSchema.parse(asset);
    const front = toFrontmatter(parsed);
    const body = String(front.body ?? '');
    delete front.body;
    // js-yaml (via gray-matter) cannot dump `undefined` — strip nested undefs.
    const content = matter.stringify(
      body,
      stripUndefinedDeep(front) as Record<string, unknown>,
    );

    const location = locationFromAsset(parsed);
    const existing = await this.findPath(parsed.id);
    let filePath: string;
    if (location) {
      filePath = this.pathFor(parsed.id, location);
      if (existing && existing !== filePath) {
        await fs.unlink(existing).catch(() => undefined);
      }
    } else {
      filePath = existing ?? this.pathFor(parsed.id);
    }

    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, content, 'utf8');
    return filePath;
  }

  /**
   * Read a knowledge asset from Markdown (searches flat + nested trees).
   */
  async read(id: string): Promise<KnowledgeAsset | null> {
    const filePath = await this.findPath(id);
    if (!filePath) return null;
    try {
      const raw = await fs.readFile(filePath, 'utf8');
      return parseMarkdown(raw);
    } catch {
      return null;
    }
  }

  /**
   * Find absolute path for an asset id, or null.
   */
  async findPath(id: string): Promise<string | null> {
    const files = await this.list();
    const target = `${id}.md`;
    for (const filePath of files) {
      if (path.basename(filePath) === target) return filePath;
    }
    return null;
  }

  /**
   * List all knowledge Markdown files (recursive).
   */
  async list(): Promise<string[]> {
    return walkMarkdownFiles(this.knowledgeDir);
  }

  /**
   * Read asset from an arbitrary file path.
   */
  async readFile(filePath: string): Promise<KnowledgeAsset> {
    try {
      const raw = await fs.readFile(filePath, 'utf8');
      return parseMarkdown(raw);
    } catch (cause) {
      throw new KMindError(`Failed to read markdown: ${filePath}`, {
        category: 'INDEX_ERROR',
        severity: 'medium',
        retryable: false,
        suggestion: 'Ensure the knowledge Markdown file is valid',
        cause,
      });
    }
  }

  /**
   * Delete asset file if present.
   */
  async remove(id: string): Promise<boolean> {
    const filePath = await this.findPath(id);
    if (!filePath) return false;
    await fs.unlink(filePath);
    return true;
  }
}

/**
 * Parse language/industry location from a personal asset.
 */
export function locationFromAsset(
  asset: KnowledgeAsset,
): KnowledgeLocation | null {
  if (asset.project !== PERSONAL_EXPERIENCE_PROJECT) return null;
  const language = readMetaString(asset.metadata, 'language');
  const industry = readMetaString(asset.metadata, 'industry');
  if (!language || !industry) return null;
  const langOk = TaxonomyIdSchema.safeParse(language);
  const indOk = TaxonomyIdSchema.safeParse(industry);
  if (!langOk.success || !indOk.success) return null;
  return { language: langOk.data, industry: indOk.data };
}

function assertTaxonomySegment(value: string): string {
  const parsed = TaxonomyIdSchema.safeParse(value);
  if (!parsed.success) {
    throw new KMindError(`Invalid taxonomy path segment: ${value}`, {
      category: 'CONFIG_ERROR',
      severity: 'high',
      retryable: false,
      suggestion: 'Use lowercase snake/kebab ids (e.g. typescript, general)',
    });
  }
  return parsed.data;
}

function readMetaString(
  metadata: Record<string, unknown>,
  key: string,
): string | undefined {
  const raw = metadata[key];
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
}

async function walkMarkdownFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      if (entry.isFile() && entry.name.endsWith('.md')) {
        out.push(full);
      }
    }
  }
  await walk(root);
  return out.sort();
}

function parseMarkdown(raw: string): KnowledgeAsset {
  const { data, content } = matter(raw);
  const asset = {
    ...fromFrontmatter(data as Record<string, unknown>),
    body: content.trim(),
  };
  return KnowledgeAssetSchema.parse(asset);
}

function toFrontmatter(asset: KnowledgeAsset): Record<string, unknown> {
  const source: Record<string, unknown> = {
    terminal: asset.source.terminal,
    raw_path: asset.source.rawPath,
    captured_at: asset.source.capturedAt,
  };
  if (asset.source.sessionId !== undefined) {
    source.session_id = asset.source.sessionId;
  }
  if (asset.source.messageRange !== undefined) {
    source.message_range = asset.source.messageRange;
  }

  const context: Record<string, unknown> = {
    problem: asset.context.problem,
    alternatives: asset.context.alternatives,
    decision: asset.context.decision,
    rationale: asset.context.rationale,
    trade_offs: asset.context.tradeOffs,
  };
  if (asset.context.outcome !== undefined) {
    context.outcome = asset.context.outcome;
  }

  return {
    id: asset.id,
    type: asset.type,
    title: asset.title,
    project: asset.project,
    timestamp: asset.timestamp,
    status: asset.status,
    confidence: asset.confidence,
    expires_at: asset.expiresAt,
    ontology_class: asset.ontologyClass,
    source,
    context,
    tags: asset.tags,
    related: asset.related,
    ...(asset.links?.length ? { links: asset.links } : {}),
    metadata: asset.metadata,
    body: asset.body,
  };
}

/**
 * Recursively remove keys with `undefined` values so js-yaml can dump.
 */
function stripUndefinedDeep(value: unknown): unknown {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value
      .map((item) => stripUndefinedDeep(item))
      .filter((item) => item !== undefined);
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v === undefined) continue;
    out[k] = stripUndefinedDeep(v);
  }
  return out;
}

function fromFrontmatter(data: Record<string, unknown>): Omit<KnowledgeAsset, 'body'> {
  const source = (data.source ?? {}) as Record<string, unknown>;
  const context = (data.context ?? {}) as Record<string, unknown>;
  return {
    id: String(data.id),
    type: data.type as KnowledgeAsset['type'],
    title: String(data.title),
    project: String(data.project ?? 'global'),
    timestamp: String(data.timestamp),
    status: (data.status as KnowledgeAsset['status']) ?? 'draft',
    confidence: Number(data.confidence ?? 0.8),
    expiresAt: (data.expires_at as string | null) ?? null,
    ontologyClass: String(data.ontology_class ?? 'BestPractice'),
    source: {
      terminal: source.terminal as KnowledgeAsset['source']['terminal'],
      sessionId: source.session_id as string | undefined,
      messageRange: source.message_range as [number, number] | undefined,
      rawPath: String(source.raw_path ?? ''),
      capturedAt: String(source.captured_at ?? data.timestamp),
    },
    context: {
      problem: String(context.problem ?? ''),
      alternatives: (context.alternatives as string[]) ?? [],
      decision: String(context.decision ?? ''),
      rationale: String(context.rationale ?? ''),
      tradeOffs: (context.trade_offs as string[]) ?? [],
      outcome: context.outcome as string | undefined,
    },
    tags: (data.tags as string[]) ?? [],
    related: (data.related as string[]) ?? [],
    links: (data.links as KnowledgeAsset['links']) ?? [],
    metadata: (data.metadata as Record<string, unknown>) ?? {},
  };
}
