import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  KnowledgeAsset,
  KnowledgeStatus,
  KnowledgeType,
} from '@kmind/shared';
import { MarkdownStore } from './markdown-store.js';
import { buildPatternSearchBlob } from '../experience/pattern-contract.js';
import { buildFtsMatch, toIndexText } from '../text/segment.js';
import { splitSections } from '../text/sections.js';
import { extractEntities } from '../entity/extract.js';
import { extractCodeAnchors, readCodeAnchors } from '../compiler/code-anchors.js';
import type { Embedder } from '../embedding/types.js';

/** Bump when derived tables (FTS layout, chunks, anchors, entities) change. */
const DERIVED_INDEX_VERSION = '4';

/** bm25 column weights: id(unindexed), title, scenario, body, tags. */
const FTS_WEIGHTS = '0.0, 6.0, 3.0, 1.0, 2.0';

function buildScenarioText(asset: KnowledgeAsset): string {
  const parts = [
    buildPatternSearchBlob({
      body: asset.body,
      type: asset.type,
      metadata: asset.metadata as Record<string, unknown>,
    }),
  ];
  const applicability = asset.metadata?.applicability as
    | { condition?: unknown }
    | undefined;
  if (typeof applicability?.condition === 'string') {
    parts.push(applicability.condition);
  }
  return parts.filter(Boolean).join('\n');
}

export interface SearchQuery {
  query?: string;
  type?: KnowledgeType;
  project?: string;
  status?: KnowledgeStatus;
  tags?: string[];
  /** Personal experience: filter by metadata.language (post-filter). */
  language?: string;
  /** Personal experience: filter by metadata.industry (post-filter). */
  industry?: string;
  limit?: number;
  minConfidence?: number;
  /** Extra OR terms appended to the FTS match (query expansion). */
  extraTerms?: string[];
}

/** One bm25-ranked fulltext hit. */
export interface RankedAsset {
  asset: KnowledgeAsset;
  /** Monotone in relevance, in (0, 1). */
  score: number;
}

/** One `## ` section hit. */
export interface ChunkHit {
  chunkId: string;
  assetId: string;
  heading: string;
  text: string;
  score: number;
}

/** Vector row cached per embedder model. */
export interface VectorRow {
  /** Asset id or chunk id (`<assetId>#<idx>`). */
  id: string;
  assetId: string;
  chunk: boolean;
  project: string;
  type: string;
  status: string;
  confidence: number;
  embedding: Float32Array;
}

export interface StoredVector {
  model: string;
  contentHash: string;
  embedding: Float32Array;
}

export interface AnchorRow {
  assetId: string;
  file: string;
  symbol: string;
}

export interface EntityRow {
  id: string;
  name: string;
  type: string;
}

export interface RebuildResult {
  assetCount: number;
  vectors: import('../embedding/index-vectors.js').VectorIndexResult | null;
}

function toBlob(embedding: Float32Array): Buffer {
  return Buffer.from(embedding.buffer, embedding.byteOffset, embedding.byteLength);
}

function fromBlob(raw: Buffer | Uint8Array): Float32Array {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  // Copy so the vector does not alias sqlite-owned memory.
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return new Float32Array(copy.buffer, 0, Math.floor(copy.byteLength / 4));
}

/**
 * SQLite index store using Node.js built-in node:sqlite.
 * Rebuildable from Markdown (R-03).
 */
export class SqliteStore {
  private readonly db: DatabaseSync;
  private readonly stmts = new Map<string, StatementSync>();
  private writeSeq = 0;
  private vectorCache = new Map<string, { version: string; rows: VectorRow[] }>();
  private relationCache: {
    version: string;
    rows: Array<{ fromId: string; toId: string; relationType: string }>;
  } | null = null;
  private anchorCache: { version: string; rows: AnchorRow[] } | null = null;

  constructor(dbPath: string) {
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA foreign_keys = ON');
  }

  private stmt(sql: string): StatementSync {
    let s = this.stmts.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.stmts.set(sql, s);
    }
    return s;
  }

  private bump(): void {
    this.writeSeq += 1;
  }

  /**
   * Cache key for derived in-memory views: local writes + other connections'
   * commits (`PRAGMA data_version`).
   */
  dataVersion(): string {
    const row = this.db.prepare('PRAGMA data_version').get() as
      | { data_version: number }
      | undefined;
    return `${row?.data_version ?? 0}:${this.writeSeq}`;
  }

  /** Run schema migrations. */
  async migrate(): Promise<void> {
    const schemaPath = resolveSchemaPath();
    const sql = readFileSync(schemaPath, 'utf8');
    this.db.exec(sql);
    // Additive columns for vaults created before these fields existed.
    for (const ddl of [
      'ALTER TABLE raw_hashes ADD COLUMN asset_id TEXT',
      "ALTER TABLE knowledge_vectors ADD COLUMN model TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE knowledge_vectors ADD COLUMN content_hash TEXT NOT NULL DEFAULT ''",
    ]) {
      try {
        this.db.exec(ddl);
      } catch {
        /* column already present */
      }
    }
    const ftsCols = this.db
      .prepare(`SELECT name FROM pragma_table_info('knowledge_fts')`)
      .all() as Array<{ name: string }>;
    if (!ftsCols.some((c) => c.name === 'scenario')) {
      this.db.exec('DROP TABLE IF EXISTS knowledge_fts');
      this.db.exec(
        `CREATE VIRTUAL TABLE knowledge_fts USING fts5(
          id UNINDEXED, title, scenario, body, tags, tokenize='porter unicode61')`,
      );
    }
    if (this.getMeta('derived_version') !== DERIVED_INDEX_VERSION) {
      this.backfillDerived();
      this.setMeta('derived_version', DERIVED_INDEX_VERSION);
    }
  }

  getMeta(key: string): string | null {
    const row = this.stmt('SELECT value FROM index_meta WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    this.stmt(
      `INSERT INTO index_meta (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(key, value);
  }

  /** Recompute FTS / chunks / anchors / entities from stored asset rows. */
  private backfillDerived(): void {
    const rows = this.db.prepare('SELECT * FROM knowledge_assets').all() as Array<
      Record<string, unknown>
    >;
    this.withTransaction(() => {
      this.db.exec('DELETE FROM knowledge_fts');
      this.db.exec('DELETE FROM knowledge_chunk_fts');
      for (const row of rows) this.indexDerived(rowToAsset(row));
    });
    this.bump();
  }

  /** Upsert a knowledge asset and refresh derived indexes. */
  async upsertAsset(asset: KnowledgeAsset): Promise<void> {
    const upsert = this.stmt(
      `INSERT INTO knowledge_assets (
        id, type, title, project, timestamp, status, confidence, expires_at,
        ontology_class, source_terminal, source_session_id, source_raw_path,
        body, context_json, tags_json, related_json, metadata, updated_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?, ?, datetime('now')
      )
      ON CONFLICT(id) DO UPDATE SET
        type=excluded.type, title=excluded.title, project=excluded.project,
        timestamp=excluded.timestamp, status=excluded.status, confidence=excluded.confidence,
        expires_at=excluded.expires_at, ontology_class=excluded.ontology_class,
        source_terminal=excluded.source_terminal, source_session_id=excluded.source_session_id,
        source_raw_path=excluded.source_raw_path, body=excluded.body,
        context_json=excluded.context_json, tags_json=excluded.tags_json,
        related_json=excluded.related_json, metadata=excluded.metadata,
        updated_at=datetime('now')`,
    );

    const metadataWithLinks = {
      ...asset.metadata,
      ...(asset.links?.length ? { links: asset.links } : {}),
    };

    this.withTransaction(() => {
      upsert.run(
        asset.id,
        asset.type,
        asset.title,
        asset.project,
        asset.timestamp,
        asset.status,
        asset.confidence,
        asset.expiresAt,
        asset.ontologyClass,
        asset.source.terminal,
        asset.source.sessionId ?? null,
        asset.source.rawPath,
        asset.body,
        JSON.stringify(asset.context),
        JSON.stringify(asset.tags),
        JSON.stringify(asset.related),
        JSON.stringify(metadataWithLinks),
      );

      this.indexDerived(asset);

      // Replace outbound edges owned by this asset (related + typed links).
      // Edges to ids missing from the index are skipped: one dangling
      // reference in a card must not abort a whole reindex.
      this.stmt('DELETE FROM relations WHERE from_id = ?').run(asset.id);
      const insertEdge = this.stmt(
        `INSERT OR IGNORE INTO relations (from_id, to_id, relation_type)
         SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM knowledge_assets WHERE id = ?)`,
      );
      const edgeStmt = {
        run: (from: string, to: string, relation: string) =>
          insertEdge.run(from, to, relation, to),
      };
      for (const relatedId of asset.related) {
        edgeStmt.run(asset.id, relatedId, 'related_to');
      }
      const links =
        asset.links?.length > 0
          ? asset.links
          : Array.isArray(asset.metadata?.links)
            ? (asset.metadata.links as Array<{ id: string; relation: string }>)
            : [];
      for (const link of links) {
        if (!link?.id || !link.relation) continue;
        edgeStmt.run(asset.id, link.id, link.relation);
      }
    });
    this.bump();
  }

  /** FTS row, `##` chunks, anchor reverse index and entity mentions. */
  private indexDerived(asset: KnowledgeAsset): void {
    this.stmt('DELETE FROM knowledge_fts WHERE id = ?').run(asset.id);
    this.stmt(
      'INSERT INTO knowledge_fts (id, title, scenario, body, tags) VALUES (?, ?, ?, ?, ?)',
    ).run(
      asset.id,
      toIndexText(asset.title),
      toIndexText(buildScenarioText(asset)),
      toIndexText(asset.body),
      toIndexText((asset.tags ?? []).join(' ')),
    );

    this.stmt('DELETE FROM knowledge_chunk_fts WHERE asset_id = ?').run(asset.id);
    this.stmt('DELETE FROM knowledge_chunks WHERE asset_id = ?').run(asset.id);
    const sections = splitSections(asset.body);
    if (sections.length >= 2) {
      const insertChunk = this.stmt(
        'INSERT INTO knowledge_chunks (id, asset_id, idx, heading, text) VALUES (?, ?, ?, ?, ?)',
      );
      const insertChunkFts = this.stmt(
        'INSERT INTO knowledge_chunk_fts (chunk_id, asset_id, heading, text) VALUES (?, ?, ?, ?)',
      );
      for (const s of sections) {
        const chunkId = `${asset.id}#${s.idx}`;
        insertChunk.run(chunkId, asset.id, s.idx, s.heading, s.text);
        insertChunkFts.run(chunkId, asset.id, toIndexText(s.heading), toIndexText(s.text));
      }
    }

    this.stmt('DELETE FROM anchor_index WHERE asset_id = ?').run(asset.id);
    const fromMeta = readCodeAnchors(asset.metadata);
    const anchors = fromMeta.length > 0 ? fromMeta : extractCodeAnchors(asset.body);
    const insertAnchor = this.stmt(
      'INSERT OR IGNORE INTO anchor_index (asset_id, file, symbol) VALUES (?, ?, ?)',
    );
    for (const a of anchors) {
      insertAnchor.run(
        asset.id,
        normalizeAnchorPath(a.file),
        (a.symbol ?? '').trim().toLowerCase(),
      );
    }

    this.stmt('DELETE FROM knowledge_entities WHERE knowledge_id = ?').run(asset.id);
    const insertEntity = this.stmt(
      'INSERT OR IGNORE INTO entities (id, name, type) VALUES (?, ?, ?)',
    );
    const insertMention = this.stmt(
      'INSERT OR IGNORE INTO knowledge_entities (knowledge_id, entity_id) VALUES (?, ?)',
    );
    for (const e of extractEntities(asset)) {
      insertEntity.run(e.id, e.name, e.type);
      insertMention.run(asset.id, e.id);
    }
  }

  /**
   * Ids that are the target of a `supersedes` edge.
   * When `asOf` is set, only superseders recorded at or before that instant count.
   */
  async listSupersededIds(ids: string[], asOf?: Date): Promise<Set<string>> {
    const unique = [
      ...new Set(
        ids.filter(
          (id) => typeof id === 'string' && id.length > 0 && id.length <= 80,
        ),
      ),
    ];
    const out = new Set<string>();
    const cutoff = asOf?.getTime();
    const chunkSize = 50;
    for (let i = 0; i < unique.length; i += chunkSize) {
      const chunk = unique.slice(i, i + chunkSize);
      const placeholders = chunk.map(() => '?').join(', ');
      const sql = `SELECT r.to_id AS to_id, a.timestamp AS timestamp
        FROM relations r
        JOIN knowledge_assets a ON a.id = r.from_id
        WHERE r.relation_type = 'supersedes' AND r.to_id IN (${placeholders})`;
      const rows = this.db.prepare(sql).all(...chunk) as Array<{
        to_id: string;
        timestamp: string;
      }>;
      for (const row of rows) {
        if (cutoff === undefined) {
          out.add(row.to_id);
          continue;
        }
        const ts = Date.parse(row.timestamp);
        if (Number.isFinite(ts) && ts <= cutoff) out.add(row.to_id);
      }
    }
    return out;
  }

  /**
   * Inbound edges to a target id, optionally filtered by relation type.
   */
  async getInboundRelations(
    toId: string,
    relationType?: string,
  ): Promise<Array<{ fromId: string; relationType: string }>> {
    const rows = relationType
      ? (this.stmt(
          `SELECT from_id, relation_type FROM relations
           WHERE to_id = ? AND relation_type = ?`,
        ).all(toId, relationType) as Array<{
          from_id: string;
          relation_type: string;
        }>)
      : (this.stmt(
          `SELECT from_id, relation_type FROM relations WHERE to_id = ?`,
        ).all(toId) as Array<{ from_id: string; relation_type: string }>);
    return rows.map((r) => ({
      fromId: r.from_id,
      relationType: r.relation_type,
    }));
  }

  async deleteAsset(id: string): Promise<void> {
    this.withTransaction(() => {
      this.stmt('DELETE FROM knowledge_fts WHERE id = ?').run(id);
      this.stmt('DELETE FROM knowledge_chunk_fts WHERE asset_id = ?').run(id);
      this.stmt('DELETE FROM chunk_vectors WHERE asset_id = ?').run(id);
      this.stmt('DELETE FROM knowledge_vectors WHERE id = ?').run(id);
      this.stmt('DELETE FROM knowledge_assets WHERE id = ?').run(id);
    });
    this.bump();
  }

  async getAsset(id: string): Promise<KnowledgeAsset | null> {
    const row = this.stmt('SELECT * FROM knowledge_assets WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToAsset(row) : null;
  }

  /** Batch lookup (avoids N+1 `getAsset` loops). Missing ids are absent. */
  async getAssets(ids: string[]): Promise<Map<string, KnowledgeAsset>> {
    const out = new Map<string, KnowledgeAsset>();
    const unique = [...new Set(ids.filter((id) => typeof id === 'string' && id))];
    for (let i = 0; i < unique.length; i += 200) {
      const chunk = unique.slice(i, i + 200);
      const rows = this.db
        .prepare(
          `SELECT * FROM knowledge_assets WHERE id IN (${chunk.map(() => '?').join(',')})`,
        )
        .all(...chunk) as Array<Record<string, unknown>>;
      for (const row of rows) {
        const a = rowToAsset(row);
        out.set(a.id, a);
      }
    }
    return out;
  }

  private filterClauses(q: SearchQuery): { clauses: string[]; params: unknown[] } {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (q.type) {
      clauses.push('type = ?');
      params.push(q.type);
    }
    if (q.project) {
      clauses.push('project = ?');
      params.push(q.project);
    }
    if (q.status) {
      clauses.push('status = ?');
      params.push(q.status);
    }
    if (q.minConfidence !== undefined) {
      clauses.push('confidence >= ?');
      params.push(q.minConfidence);
    }
    return { clauses, params };
  }

  private postFilter(assets: KnowledgeAsset[], q: SearchQuery): KnowledgeAsset[] {
    let out = assets;
    if (q.language) {
      const lang = q.language;
      out = out.filter(
        (a) => a.metadata?.language === lang || a.tags.includes(`lang:${lang}`),
      );
    }
    if (q.industry) {
      const industry = q.industry;
      out = out.filter(
        (a) =>
          a.metadata?.industry === industry ||
          a.tags.includes(`industry:${industry}`),
      );
    }
    return out;
  }

  /**
   * bm25-ranked fulltext over segmented title / scenario / body / tags,
   * with metadata filters applied before truncation.
   */
  async fulltextRanked(q: SearchQuery): Promise<RankedAsset[]> {
    const limit = q.limit ?? 10;
    const match = buildFtsMatch(q.query ?? '', q.extraTerms ?? []);
    if (!match) return [];
    let ranked: Array<{ id: string; rank: number }>;
    try {
      ranked = this.stmt(
        `SELECT id, bm25(knowledge_fts, ${FTS_WEIGHTS}) AS rank
         FROM knowledge_fts WHERE knowledge_fts MATCH ? ORDER BY rank LIMIT ?`,
      ).all(match, Math.min(2000, Math.max(50, limit * 20))) as Array<{
        id: string;
        rank: number;
      }>;
    } catch {
      return [];
    }
    if (ranked.length === 0) return [];
    const { clauses, params } = this.filterClauses(q);
    const ids = ranked.map((r) => r.id);
    const kept = new Map<string, KnowledgeAsset>();
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200);
      const where = [
        `id IN (${chunk.map(() => '?').join(',')})`,
        ...clauses,
      ].join(' AND ');
      const rows = this.db
        .prepare(`SELECT * FROM knowledge_assets WHERE ${where}`)
        .all(...(chunk as string[]), ...(params as Array<string | number>)) as Array<
        Record<string, unknown>
      >;
      for (const row of rows) {
        const a = rowToAsset(row);
        kept.set(a.id, a);
      }
    }
    const ordered: RankedAsset[] = [];
    for (const r of ranked) {
      const asset = kept.get(r.id);
      if (!asset) continue;
      const x = Math.max(0, -r.rank);
      ordered.push({ asset, score: x / (1 + x) });
    }
    const filtered = new Set(
      this.postFilter(
        ordered.map((o) => o.asset),
        q,
      ).map((a) => a.id),
    );
    return ordered.filter((o) => filtered.has(o.asset.id)).slice(0, limit);
  }

  /** bm25-ranked `## ` section hits (optionally restricted to some assets). */
  async chunkMatches(
    query: string,
    opts: { limit?: number; assetIds?: string[]; extraTerms?: string[] } = {},
  ): Promise<ChunkHit[]> {
    const match = buildFtsMatch(query, opts.extraTerms ?? []);
    if (!match) return [];
    const limit = opts.limit ?? 20;
    let rows: Array<{ chunk_id: string; asset_id: string; rank: number }>;
    try {
      rows = this.stmt(
        `SELECT chunk_id, asset_id, bm25(knowledge_chunk_fts, 0.0, 0.0, 2.0, 1.0) AS rank
         FROM knowledge_chunk_fts WHERE knowledge_chunk_fts MATCH ? ORDER BY rank LIMIT ?`,
      ).all(match, opts.assetIds ? 2000 : limit) as typeof rows;
    } catch {
      return [];
    }
    const allow = opts.assetIds ? new Set(opts.assetIds) : null;
    const picked = rows.filter((r) => !allow || allow.has(r.asset_id)).slice(0, limit);
    if (picked.length === 0) return [];
    const chunkRows = this.db
      .prepare(
        `SELECT id, heading, text FROM knowledge_chunks WHERE id IN (${picked
          .map(() => '?')
          .join(',')})`,
      )
      .all(...picked.map((p) => p.chunk_id)) as Array<{
      id: string;
      heading: string;
      text: string;
    }>;
    const byId = new Map(chunkRows.map((c) => [c.id, c]));
    const out: ChunkHit[] = [];
    for (const p of picked) {
      const c = byId.get(p.chunk_id);
      if (!c) continue;
      const x = Math.max(0, -p.rank);
      out.push({
        chunkId: p.chunk_id,
        assetId: p.asset_id,
        heading: c.heading,
        text: c.text,
        score: x / (1 + x),
      });
    }
    return out;
  }

  /** Sections of one or more assets (all when omitted). */
  async listChunks(
    assetIds?: string[],
  ): Promise<Array<{ id: string; assetId: string; idx: number; heading: string; text: string }>> {
    type Row = { id: string; asset_id: string; idx: number; heading: string; text: string };
    let rows: Row[] = [];
    if (!assetIds) {
      rows = this.db
        .prepare('SELECT id, asset_id, idx, heading, text FROM knowledge_chunks ORDER BY asset_id, idx')
        .all() as Row[];
    } else {
      for (let i = 0; i < assetIds.length; i += 200) {
        const chunk = assetIds.slice(i, i + 200);
        if (chunk.length === 0) continue;
        rows.push(
          ...(this.db
            .prepare(
              `SELECT id, asset_id, idx, heading, text FROM knowledge_chunks
               WHERE asset_id IN (${chunk.map(() => '?').join(',')}) ORDER BY asset_id, idx`,
            )
            .all(...chunk) as Row[]),
        );
      }
    }
    return rows.map((r) => ({
      id: r.id,
      assetId: r.asset_id,
      idx: r.idx,
      heading: r.heading,
      text: r.text,
    }));
  }

  async queryAssets(q: SearchQuery): Promise<KnowledgeAsset[]> {
    if (q.query && q.query.trim()) {
      return (await this.fulltextRanked(q)).map((r) => r.asset);
    }
    const limit = q.limit ?? 10;
    const { clauses, params } = this.filterClauses(q);
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const sql = `SELECT * FROM knowledge_assets ${where} ORDER BY timestamp DESC LIMIT ?`;
    params.push(limit);
    const rows = this.db
      .prepare(sql)
      .all(...(params as Array<string | number | null>)) as Array<
      Record<string, unknown>
    >;
    return this.postFilter(rows.map(rowToAsset), q);
  }

  async countAssets(): Promise<number> {
    const row = this.stmt('SELECT COUNT(*) as c FROM knowledge_assets').get() as {
      c: number;
    };
    return row.c;
  }

  /**
   * Count assets grouped by a field (type or project). Returns exact counts
   * via SQL GROUP BY, not limited to 1000 rows.
   */
  async countByField(
    field: 'type' | 'project',
  ): Promise<Record<string, number>> {
    const column = field === 'type' ? 'type' : 'project';
    const rows = this.db
      .prepare(`SELECT ${column} as key, COUNT(*) as c FROM knowledge_assets GROUP BY ${column}`)
      .all() as Array<{ key: string | null; c: number }>;
    const result: Record<string, number> = {};
    for (const row of rows) {
      const key = row.key ?? 'global';
      result[key] = row.c;
    }
    return result;
  }

  async upsertVector(
    id: string,
    embedding: Float32Array,
    meta: { model?: string; contentHash?: string } = {},
  ): Promise<void> {
    this.stmt(
      `INSERT INTO knowledge_vectors (id, embedding, dimension, model, content_hash)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET embedding=excluded.embedding,
         dimension=excluded.dimension, model=excluded.model,
         content_hash=excluded.content_hash`,
    ).run(id, toBlob(embedding), embedding.length, meta.model ?? '', meta.contentHash ?? '');
    this.bump();
  }

  async upsertChunkVector(
    chunkId: string,
    assetId: string,
    embedding: Float32Array,
    meta: { model: string; contentHash: string },
  ): Promise<void> {
    this.stmt(
      `INSERT INTO chunk_vectors (chunk_id, asset_id, model, content_hash, embedding, dimension)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(chunk_id) DO UPDATE SET asset_id=excluded.asset_id, model=excluded.model,
         content_hash=excluded.content_hash, embedding=excluded.embedding,
         dimension=excluded.dimension`,
    ).run(chunkId, assetId, meta.model, meta.contentHash, toBlob(embedding), embedding.length);
    this.bump();
  }

  /** Drop chunk vectors whose chunk no longer exists (after re-chunking). */
  async pruneChunkVectors(): Promise<void> {
    this.db.exec(
      'DELETE FROM chunk_vectors WHERE chunk_id NOT IN (SELECT id FROM knowledge_chunks)',
    );
    this.bump();
  }

  /** All stored vectors (asset + chunk) keyed by id, for reuse on rebuild. */
  async snapshotVectors(): Promise<Map<string, StoredVector>> {
    const out = new Map<string, StoredVector>();
    const assets = this.db
      .prepare('SELECT id, model, content_hash, embedding FROM knowledge_vectors')
      .all() as Array<{ id: string; model: string; content_hash: string; embedding: Buffer }>;
    for (const r of assets) {
      out.set(r.id, {
        model: r.model,
        contentHash: r.content_hash,
        embedding: fromBlob(r.embedding),
      });
    }
    const chunks = this.db
      .prepare('SELECT chunk_id, model, content_hash, embedding FROM chunk_vectors')
      .all() as Array<{ chunk_id: string; model: string; content_hash: string; embedding: Buffer }>;
    for (const r of chunks) {
      out.set(r.chunk_id, {
        model: r.model,
        contentHash: r.content_hash,
        embedding: fromBlob(r.embedding),
      });
    }
    return out;
  }

  /** Legacy accessor: asset-level vectors of every model. */
  async getVectors(filter?: {
    project?: string;
    type?: string;
    status?: string;
  }): Promise<Array<{ id: string; embedding: Float32Array }>> {
    let sql = `SELECT v.id, v.embedding FROM knowledge_vectors v
               JOIN knowledge_assets a ON a.id = v.id`;
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.project) {
      clauses.push('a.project = ?');
      params.push(filter.project);
    }
    if (filter?.type) {
      clauses.push('a.type = ?');
      params.push(filter.type);
    }
    if (filter?.status) {
      clauses.push('a.status = ?');
      params.push(filter.status);
    }
    if (clauses.length) sql += ` WHERE ${clauses.join(' AND ')}`;
    const rows = this.db
      .prepare(sql)
      .all(...(params as Array<string | number | null>)) as Array<{
      id: string;
      embedding: Buffer | Uint8Array;
    }>;
    return rows.map((r) => ({ id: r.id, embedding: fromBlob(r.embedding) }));
  }

  /**
   * Asset + chunk vectors of one embedder model, cached in memory until the
   * index changes (this or another connection).
   */
  async vectorIndex(model: string): Promise<VectorRow[]> {
    const version = this.dataVersion();
    const hit = this.vectorCache.get(model);
    if (hit && hit.version === version) return hit.rows;
    type Row = {
      id: string;
      asset_id: string;
      project: string;
      type: string;
      status: string;
      confidence: number;
      embedding: Buffer;
    };
    const assetRows = this.db
      .prepare(
        `SELECT v.id AS id, v.id AS asset_id, a.project, a.type, a.status, a.confidence, v.embedding
         FROM knowledge_vectors v JOIN knowledge_assets a ON a.id = v.id WHERE v.model = ?`,
      )
      .all(model) as Row[];
    const chunkRows = this.db
      .prepare(
        `SELECT c.chunk_id AS id, c.asset_id AS asset_id, a.project, a.type, a.status, a.confidence, c.embedding
         FROM chunk_vectors c JOIN knowledge_assets a ON a.id = c.asset_id WHERE c.model = ?`,
      )
      .all(model) as Row[];
    const rows: VectorRow[] = [];
    for (const [list, chunk] of [
      [assetRows, false],
      [chunkRows, true],
    ] as const) {
      for (const r of list) {
        rows.push({
          id: r.id,
          assetId: r.asset_id,
          chunk,
          project: r.project,
          type: r.type,
          status: r.status,
          confidence: Number(r.confidence),
          embedding: fromBlob(r.embedding),
        });
      }
    }
    this.vectorCache.set(model, { version, rows });
    return rows;
  }

  /** How many assets carry a vector of `model` (staleness signal). */
  async vectorCoverage(model: string): Promise<{ assets: number; embedded: number }> {
    const assets = await this.countAssets();
    const row = this.stmt(
      `SELECT COUNT(*) AS c FROM knowledge_vectors v
       JOIN knowledge_assets a ON a.id = v.id WHERE v.model = ?`,
    ).get(model) as { c: number };
    return { assets, embedded: row.c };
  }

  async getRelated(id: string, depth = 1): Promise<string[]> {
    const visited = new Set<string>([id]);
    let frontier = [id];
    for (let d = 0; d < depth; d++) {
      const next: string[] = [];
      for (const cur of frontier) {
        const rows = this.stmt(
          `SELECT to_id AS id FROM relations WHERE from_id = ?
           UNION
           SELECT from_id AS id FROM relations WHERE to_id = ?`,
        ).all(cur, cur) as Array<{ id: string }>;
        for (const r of rows) {
          if (!visited.has(r.id)) {
            visited.add(r.id);
            next.push(r.id);
          }
        }
      }
      frontier = next;
    }
    visited.delete(id);
    return [...visited];
  }

  async getRelations(): Promise<
    Array<{ fromId: string; toId: string; relationType: string }>
  > {
    const version = this.dataVersion();
    if (this.relationCache && this.relationCache.version === version) {
      return this.relationCache.rows;
    }
    const rows = this.db
      .prepare('SELECT from_id, to_id, relation_type FROM relations')
      .all() as Array<{ from_id: string; to_id: string; relation_type: string }>;
    const mapped = rows.map((r) => ({
      fromId: r.from_id,
      toId: r.to_id,
      relationType: r.relation_type,
    }));
    this.relationCache = { version, rows: mapped };
    return mapped;
  }

  /** Every anchor_index row (cached per index version). */
  async listAnchorRows(): Promise<AnchorRow[]> {
    const version = this.dataVersion();
    if (this.anchorCache && this.anchorCache.version === version) {
      return this.anchorCache.rows;
    }
    const rows = this.db
      .prepare('SELECT asset_id, file, symbol FROM anchor_index')
      .all() as Array<{ asset_id: string; file: string; symbol: string }>;
    const mapped = rows.map((r) => ({ assetId: r.asset_id, file: r.file, symbol: r.symbol }));
    this.anchorCache = { version, rows: mapped };
    return mapped;
  }

  /** Entities whose normalized name is in `names` (lowercase compare). */
  async findEntitiesByName(names: string[]): Promise<EntityRow[]> {
    const unique = [...new Set(names.map((n) => n.trim().toLowerCase()).filter(Boolean))];
    const out: EntityRow[] = [];
    for (let i = 0; i < unique.length; i += 200) {
      const chunk = unique.slice(i, i + 200);
      out.push(
        ...(this.db
          .prepare(
            `SELECT id, name, type FROM entities WHERE lower(name) IN (${chunk
              .map(() => '?')
              .join(',')})`,
          )
          .all(...chunk) as unknown as EntityRow[]),
      );
    }
    return out;
  }

  /** File entities whose path ends with `/<suffix>` (basename / partial path). */
  async findFileEntitiesBySuffix(suffix: string): Promise<EntityRow[]> {
    const s = suffix.trim().toLowerCase();
    if (s.length < 3) return [];
    return this.stmt(
      `SELECT id, name, type FROM entities
       WHERE type = 'file' AND (lower(name) = ? OR substr(lower(name), -length(?) - 1) = '/' || ?)`,
    ).all(s, s, s) as unknown as EntityRow[];
  }

  /** Mentions: (assetId, entityId) pairs for the given entities. */
  async entityMentions(
    entityIds: string[],
  ): Promise<Array<{ assetId: string; entityId: string }>> {
    const unique = [...new Set(entityIds)];
    const out: Array<{ assetId: string; entityId: string }> = [];
    for (let i = 0; i < unique.length; i += 200) {
      const chunk = unique.slice(i, i + 200);
      if (chunk.length === 0) continue;
      const rows = this.db
        .prepare(
          `SELECT knowledge_id, entity_id FROM knowledge_entities
           WHERE entity_id IN (${chunk.map(() => '?').join(',')})`,
        )
        .all(...chunk) as Array<{ knowledge_id: string; entity_id: string }>;
      for (const r of rows) out.push({ assetId: r.knowledge_id, entityId: r.entity_id });
    }
    return out;
  }

  /** Entities mentioned by one asset. */
  async entitiesForAsset(assetId: string): Promise<EntityRow[]> {
    return this.stmt(
      `SELECT e.id, e.name, e.type FROM knowledge_entities ke
       JOIN entities e ON e.id = ke.entity_id WHERE ke.knowledge_id = ? ORDER BY e.type, e.name`,
    ).all(assetId) as unknown as EntityRow[];
  }

  /** Drop the entity layer (eval `no_entities` ablation). */
  clearEntities(): void {
    this.db.exec('DELETE FROM knowledge_entities');
    this.db.exec('DELETE FROM entities');
    this.bump();
  }

  /** Entity → mention count, highest first (vault-wide). */
  async entityStats(limit = 50): Promise<Array<EntityRow & { cards: number }>> {
    return this.stmt(
      `SELECT e.id, e.name, e.type, COUNT(ke.knowledge_id) AS cards
       FROM entities e JOIN knowledge_entities ke ON ke.entity_id = e.id
       GROUP BY e.id ORDER BY cards DESC, e.name LIMIT ?`,
    ).all(Math.max(1, Math.min(limit, 1000))) as unknown as Array<EntityRow & { cards: number }>;
  }

  async setRawHash(
    pathKey: string,
    hash: string,
    status: 'pending' | 'compiled' | 'failed',
    assetId?: string,
  ): Promise<void> {
    this.stmt(
      `INSERT INTO raw_hashes (path, hash, compiled_at, status, asset_id)
       VALUES (?, ?, datetime('now'), ?, ?)
       ON CONFLICT(path) DO UPDATE SET
         hash=excluded.hash,
         compiled_at=excluded.compiled_at,
         status=excluded.status,
         asset_id=COALESCE(excluded.asset_id, raw_hashes.asset_id)`,
    ).run(pathKey, hash, status, assetId ?? null);
  }

  async getRawHash(
    pathKey: string,
  ): Promise<{ hash: string; status: string; assetId: string | null } | null> {
    const row = this.stmt('SELECT hash, status, asset_id FROM raw_hashes WHERE path = ?').get(
      pathKey,
    ) as { hash: string; status: string; asset_id: string | null } | undefined;
    return row
      ? { hash: row.hash, status: row.status, assetId: row.asset_id }
      : null;
  }

  /**
   * Find asset id previously compiled from a raw path (stable recompile).
   */
  async findAssetIdByRawPath(rawPath: string): Promise<string | null> {
    const fromHash = this.stmt('SELECT asset_id FROM raw_hashes WHERE path = ?').get(rawPath) as
      | { asset_id: string | null }
      | undefined;
    if (fromHash?.asset_id) return fromHash.asset_id;
    const fromAsset = this.stmt(
      'SELECT id FROM knowledge_assets WHERE source_raw_path = ? LIMIT 1',
    ).get(rawPath) as { id: string } | undefined;
    return fromAsset?.id ?? null;
  }

  async setCompileState(phase: string, rawPath?: string): Promise<void> {
    this.stmt(
      `INSERT INTO compile_state (id, last_phase, last_raw_path, updated_at)
       VALUES (1, ?, ?, datetime('now'))
       ON CONFLICT(id) DO UPDATE SET last_phase=excluded.last_phase,
         last_raw_path=excluded.last_raw_path, updated_at=datetime('now')`,
    ).run(phase, rawPath ?? null);
  }

  async getCompileState(): Promise<{
    lastPhase: string;
    lastRawPath: string | null;
  } | null> {
    const row = this.stmt(
      'SELECT last_phase, last_raw_path FROM compile_state WHERE id = 1',
    ).get() as { last_phase: string; last_raw_path: string | null } | undefined;
    return row
      ? { lastPhase: row.last_phase, lastRawPath: row.last_raw_path }
      : null;
  }

  async getLastCompileTime(): Promise<string | null> {
    const row = this.stmt(
      `SELECT MAX(compiled_at) as t FROM raw_hashes WHERE status = 'compiled'`,
    ).get() as { t: string | null };
    return row.t;
  }

  /**
   * Rebuild entire index from Markdown knowledge directory.
   * Backfills metadata.codeAnchors from ## 代码锚点 / path:line when missing.
   * Two-pass upsert so related/links FK targets exist before edges are written.
   * Vectors are re-embedded with `embedder` (offline n-gram default), reusing
   * previous vectors whose model + content hash still match; `null` skips them.
   */
  async rebuildFromMarkdown(
    knowledgeDir: string,
    opts: { embedder?: Embedder | null } = {},
  ): Promise<RebuildResult> {
    const { enrichAssetCodeAnchors } = await import(
      '../compiler/code-anchors.js'
    );
    const previous = await this.snapshotVectors();
    const store = new MarkdownStore(knowledgeDir);
    const files = await store.list();
    this.withTransaction(() => {
      this.db.exec('DELETE FROM knowledge_fts');
      this.db.exec('DELETE FROM knowledge_chunk_fts');
      this.db.exec('DELETE FROM relations');
      this.db.exec('DELETE FROM knowledge_entities');
      this.db.exec('DELETE FROM entities');
      this.db.exec('DELETE FROM anchor_index');
      this.db.exec('DELETE FROM knowledge_chunks');
      this.db.exec('DELETE FROM chunk_vectors');
      this.db.exec('DELETE FROM knowledge_vectors');
      this.db.exec('DELETE FROM knowledge_assets');
    });
    this.bump();
    const assets = [];
    for (const file of files) {
      const raw = await store.readFile(file);
      const asset = enrichAssetCodeAnchors(raw);
      const before = JSON.stringify(raw.metadata?.codeAnchors ?? null);
      const after = JSON.stringify(asset.metadata?.codeAnchors ?? null);
      if (before !== after) {
        await store.write(asset);
      }
      assets.push(asset);
    }
    // Pass 1: rows only (no outbound edges) so every id exists.
    for (const asset of assets) {
      await this.upsertAsset({ ...asset, related: [], links: [] });
    }
    // Pass 2: restore related/links edges.
    for (const asset of assets) {
      await this.upsertAsset(asset);
    }
    let vectors: RebuildResult['vectors'] = null;
    if (opts.embedder !== null) {
      const { indexAssetVectors } = await import('../embedding/index-vectors.js');
      const { defaultEmbedder } = await import('../embedding/resolve.js');
      vectors = await indexAssetVectors(this, opts.embedder ?? defaultEmbedder(), assets, {
        previous,
      });
    }
    return { assetCount: assets.length, vectors };
  }

  close(): void {
    this.db.close();
  }

  private withTransaction(fn: () => void): void {
    this.db.exec('BEGIN');
    try {
      fn();
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }
}

/** Lowercase, forward slashes, no leading `./` (anchor_index key). */
export function normalizeAnchorPath(file: string): string {
  return file.trim().replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
}

function rowToAsset(row: Record<string, unknown>): KnowledgeAsset {
  const meta = JSON.parse(String(row.metadata || '{}')) as Record<string, unknown>;
  return {
    id: String(row.id),
    type: row.type as KnowledgeAsset['type'],
    title: String(row.title),
    project: String(row.project),
    timestamp: String(row.timestamp),
    status: row.status as KnowledgeAsset['status'],
    confidence: Number(row.confidence),
    expiresAt: (row.expires_at as string | null) ?? null,
    ontologyClass: String(row.ontology_class),
    source: {
      terminal: row.source_terminal as KnowledgeAsset['source']['terminal'],
      sessionId: (row.source_session_id as string | null) ?? undefined,
      rawPath: String(row.source_raw_path),
      capturedAt: String(row.timestamp),
    },
    context: JSON.parse(String(row.context_json || '{}')),
    tags: JSON.parse(String(row.tags_json || '[]')),
    related: JSON.parse(String(row.related_json || '[]')),
    links: Array.isArray(meta.links) ? (meta.links as KnowledgeAsset['links']) : [],
    body: String(row.body),
    metadata: JSON.parse(String(row.metadata || '{}')),
  };
}

function resolveSchemaPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(here, 'migrations', 'schema.sql'),
    join(here, '..', 'storage', 'migrations', 'schema.sql'),
    join(process.cwd(), 'packages', 'core', 'src', 'storage', 'migrations', 'schema.sql'),
    join(process.cwd(), 'packages', 'core', 'dist', 'storage', 'migrations', 'schema.sql'),
  ];
  for (const c of candidates) {
    try {
      readFileSync(c);
      return c;
    } catch {
      /* try next */
    }
  }
  throw new Error('schema.sql not found');
}
