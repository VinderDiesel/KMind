import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

/** Max top-hit rows kept per log line (enough for ranking QA, not full result dumps). */
export const SEARCH_QUERY_LOG_TOP_HITS = 5;

/** Max hit rows retained for UI drill-down. */
export const SEARCH_QUERY_LOG_HIT_CAP = 20;

/** Subdir under vault `audit/` for hybrid search / pack query logs. */
export const SEARCH_QUERY_LOG_DIRNAME = 'search-queries';

export type SearchQueryLogKind = 'search' | 'pack';

export interface SearchQueryLogHit {
  id: string;
  score: number;
  matchedBy?: string[];
  title?: string;
  vault?: string;
  /** Result role after pack assembly. */
  role?: 'focus' | 'alternative' | 'related' | 'facet' | 'result';
}

/** How a pack organized the retrieved hits into an Agent payload. */
export interface SearchQueryLogAssembly {
  mode: 'id' | 'query' | 'empty';
  detail?: 'brief' | 'standard' | 'full';
  intent?: string;
  focusId?: string | null;
  focusMatchedBy?: string[];
  alternativeIds?: string[];
  relatedIds?: string[];
  facetTypes?: string[];
  neighborhoodCount?: number;
  hints?: string[];
  nextQueries?: string[];
  budget?: {
    maxChars: number;
    usedChars: number;
    truncated: boolean;
    truncatedSections: string[];
    stopReason: string;
  };
}

/**
 * One vault-local search/pack query record (JSONL under `audit/search-queries/`).
 * Lives only in the active vault (global `~/.kmind` or project `.kmind-knowledge/`).
 */
export interface SearchQueryLogEntry {
  /** Stable id for UI drill-down. Older lines without id get a legacy key on read. */
  id?: string;
  kind: SearchQueryLogKind;
  query: string;
  project?: string;
  type?: string;
  limit?: number;
  resultCount: number;
  topHits: SearchQueryLogHit[];
  /** Returned hits with match channels, capped for local audit size. */
  hits?: SearchQueryLogHit[];
  empty: boolean;
  latencyMs: number;
  /** Caller channel: cli | mcp | ui | engine | … */
  source?: string;
  cacheHit?: boolean;
  /** Pack focus id when kind=pack. */
  focusId?: string | null;
  /** Dual-vault: all | project | personal | explicit */
  scope?: string;
  /** Vault roots consulted for this query. */
  vaults?: string[];
  /** How many topHits came from the personal vault. */
  personalHitCount?: number;
  /** Pre-freshness candidate counts per retrieve channel. */
  channels?: Record<string, number>;
  /** Dual-vault: channel candidate counts per vault label. */
  channelsByVault?: Record<string, Record<string, number>>;
  /** Retrieve / pack machine hints. */
  hints?: string[];
  /** Pack disclosure assembly, omitted for plain search. */
  assembly?: SearchQueryLogAssembly;
  timestamp: string;
}

/**
 * Absolute path for a day's search-query JSONL file.
 */
export function searchQueryLogPath(auditDir: string, dayIsoDate: string): string {
  return path.join(auditDir, SEARCH_QUERY_LOG_DIRNAME, `${dayIsoDate}.jsonl`);
}

/**
 * Append one search/pack query log line under `vault/audit/search-queries/YYYY-MM-DD.jsonl`.
 * Never throws to callers — failures are swallowed so recall paths stay available.
 */
export async function appendSearchQueryLog(
  auditDir: string,
  entry: Omit<SearchQueryLogEntry, 'timestamp'> & { timestamp?: string },
): Promise<void> {
  try {
    const timestamp = entry.timestamp ?? new Date().toISOString();
    const hits = (entry.hits ?? entry.topHits ?? []).slice(
      0,
      SEARCH_QUERY_LOG_HIT_CAP,
    );
    const full: SearchQueryLogEntry = {
      ...entry,
      id: entry.id?.trim() || randomUUID(),
      query: entry.query ?? '',
      hits,
      topHits: (entry.topHits?.length ? entry.topHits : hits).slice(
        0,
        SEARCH_QUERY_LOG_TOP_HITS,
      ),
      timestamp,
    };
    const day = full.timestamp.slice(0, 10);
    const dir = path.join(auditDir, SEARCH_QUERY_LOG_DIRNAME);
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, `${day}.jsonl`);
    await fs.appendFile(file, `${JSON.stringify(full)}\n`, 'utf8');
  } catch {
    // Observability must not break search/pack.
  }
}

/**
 * List recent search/pack query logs, newest first. Missing files yield [].
 */
export async function listSearchQueryLogs(options: {
  auditDir: string;
  windowHours?: number;
  limit?: number;
  kind?: SearchQueryLogKind;
  now?: Date;
}): Promise<SearchQueryLogEntry[]> {
  const windowHours = Math.max(1, Math.floor(options.windowHours ?? 168));
  const limit = Math.max(1, Math.min(500, Math.floor(options.limit ?? 100)));
  const now = options.now ?? new Date();
  const startMs = now.getTime() - windowHours * 60 * 60 * 1000;
  const rows = await readSearchQueryLogFiles(options.auditDir);
  const kept: SearchQueryLogEntry[] = [];
  for (const row of rows) {
    const ts = Date.parse(row.timestamp);
    if (!Number.isFinite(ts) || ts < startMs || ts > now.getTime()) continue;
    if (options.kind && row.kind !== options.kind) continue;
    kept.push(row);
  }
  kept.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  return kept.slice(0, limit);
}

/**
 * Load one query log by id, including legacy lines that never stored an id.
 */
export async function getSearchQueryLog(
  auditDir: string,
  id: string,
): Promise<SearchQueryLogEntry | null> {
  const want = id.trim();
  if (!want) return null;
  const rows = await readSearchQueryLogFiles(auditDir);
  return rows.find((row) => row.id === want) ?? null;
}

async function readSearchQueryLogFiles(
  auditDir: string,
): Promise<SearchQueryLogEntry[]> {
  const dir = path.join(auditDir, SEARCH_QUERY_LOG_DIRNAME);
  let names: string[] = [];
  try {
    names = (await fs.readdir(dir)).filter((n) => n.endsWith('.jsonl')).sort();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return [];
    throw err;
  }
  const out: SearchQueryLogEntry[] = [];
  for (const name of names) {
    const day = name.replace(/\.jsonl$/, '');
    let text: string;
    try {
      text = await fs.readFile(path.join(dir, name), 'utf8');
    } catch {
      continue;
    }
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const trimmed = lines[i]?.trim() ?? '';
      if (!trimmed) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== 'object') continue;
      const entry = parsed as SearchQueryLogEntry;
      if (typeof entry.timestamp !== 'string' || typeof entry.kind !== 'string') {
        continue;
      }
      out.push({
        ...entry,
        id: entry.id?.trim() || `legacy:${day}:${i}`,
        topHits: Array.isArray(entry.topHits) ? entry.topHits : [],
        hits: Array.isArray(entry.hits)
          ? entry.hits
          : Array.isArray(entry.topHits)
            ? entry.topHits
            : [],
      });
    }
  }
  return out;
}
