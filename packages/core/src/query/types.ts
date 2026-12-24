import type {
  ContextPack,
  KnowledgeAsset,
  KnowledgeStatus,
  KnowledgeType,
} from '@kmind/shared';
import type { FreshnessJudge } from '@kmind/freshness-judge';
import type { BuildContextPackOptions } from './context-pack.js';

export interface SearchQuery {
  query: string;
  type?: KnowledgeType;
  project?: string;
  status?: KnowledgeStatus;
  tags?: string[];
  limit?: number;
  minConfidence?: number;
  /**
   * Optional caller channel for `audit/search-queries/` logs
   * (e.g. `cli` | `mcp` | `ui`).
   */
  source?: string;
  /** Keep deprecated, expired, and superseded cards in the current view. */
  includeStale?: boolean;
  /** ISO datetime. Historical view; skips model downrank. */
  asOf?: string;
  /**
   * Injected judge. `null` forces rules. Omit to load the artifact when present.
   */
  judge?: FreshnessJudge | null;
  /**
   * When false, skip appendSearchQueryLog (scoped dual-vault parent logs once).
   * Default true.
   */
  auditLog?: boolean;
}

export type VaultScopeLabel = 'project' | 'personal';

export interface SearchResult {
  asset: KnowledgeAsset;
  score: number;
  matchedBy: Array<
    'fulltext' | 'semantic' | 'graph' | 'structured' | 'id' | 'entity' | 'anchor'
  >;
  highlights?: string[];
  /** True when an exact id lookup is outside the current or as-of view. */
  stale?: boolean;
  /** Which vault produced this hit when using scoped dual-vault search. */
  vault?: VaultScopeLabel;
  /** Absolute vault root path for attribution. */
  vaultRoot?: string;
}

/** Hits plus retrieve diagnostics used by query-log drill-down. */
export interface SearchTrace {
  hits: SearchResult[];
  /** Pre-freshness candidate counts per retrieve channel. */
  channels?: Record<string, number>;
  /** Dual-vault: channel counts keyed by vault label. */
  channelsByVault?: Record<string, Record<string, number>>;
  hints?: string[];
}

export interface QueryEngine {
  search(q: SearchQuery): Promise<SearchResult[]>;
  /**
   * Same as `search`, plus channel candidate counts for observability.
   * Optional so mock engines can keep implementing `search` only.
   */
  searchDetailed?(q: SearchQuery): Promise<SearchTrace>;
  getById(id: string): Promise<KnowledgeAsset | null>;
  related(id: string, depth?: number): Promise<KnowledgeAsset[]>;
  graphQuery(cypherLike: string): Promise<unknown[]>;
  status(): Promise<Record<string, unknown>>;
  /** Resolve open/addressed/verified for a problem id via solves+verifies edges. */
  problemStatus(problemId: string): Promise<unknown>;
  /** Coverage vs catalog-only: complete=false means do not claim「已完整」. */
  coverage(opts: {
    project: string;
    topic?: string;
    hubId?: string;
  }): Promise<unknown>;
  /** ADR-002 structured recall pack for Agents (no LLM summary). */
  pack(opts: BuildContextPackOptions): Promise<ContextPack>;
}
