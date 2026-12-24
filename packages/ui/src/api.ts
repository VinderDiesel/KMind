export interface SearchHit {
  id: string;
  title: string;
  type: string;
  project: string;
  score: number;
  matchedBy: string[];
}

export type GraphScope = 'project' | 'personal' | 'fusion';

export interface EgoNode {
  id: string;
  title: string;
  type: string;
  hop: number;
  project: string;
  status: string;
  ontologyClass: string;
  hasHealthIssue: boolean;
  hasCodeAnchors?: boolean;
  codeAnchorCount?: number;
  vault?: 'project' | 'personal';
  alsoInPersonal?: boolean;
}

export interface CodeAnchor {
  file: string;
  symbol?: string;
  kind?: string;
  line?: number;
  projectPath?: string;
  confidence?: number;
}

export interface AssetDetail {
  id: string;
  title: string;
  type: string;
  project: string;
  body?: string;
  related?: string[];
  links?: Array<{ id: string; relation: string }>;
  metadata?: { codeAnchors?: CodeAnchor[]; [k: string]: unknown };
}

export interface EgoLink {
  source: string;
  target: string;
  relationType: string;
}

export interface EgoGraph {
  focusId?: string;
  mode?: 'global' | 'ego' | 'fusion';
  scope?: GraphScope;
  vault?: 'project' | 'personal';
  vaults?: { project: boolean; personal: boolean };
  hints?: string[];
  depth?: number;
  nodeCap: number;
  truncated: boolean;
  totalCandidates: number;
  project?: string;
  types?: string[];
  nodes: EgoNode[];
  links: EgoLink[];
}

export interface HealthIssue {
  rule: string;
  severity: 'low' | 'medium' | 'high';
  assetId?: string;
  message: string;
}

export interface HealthSummary {
  checkedAt: string;
  issueCount: number;
  totalIssueCount?: number;
  byRule: Record<string, number>;
  issues: HealthIssue[];
}

export interface VaultStatus {
  vaultPath: string;
  assetCount: number;
  lastCompileAt: string | null;
  compileState: unknown;
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path);
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

/** Search knowledge assets. */
export function searchAssets(q: string, limit = 12): Promise<{ results: SearchHit[] }> {
  return getJson(`/api/search?q=${encodeURIComponent(q)}&limit=${limit}`);
}

/** List recent assets (no query required). */
export function listAssets(limit = 20): Promise<{ results: SearchHit[] }> {
  return getJson(`/api/assets?limit=${limit}`);
}

/** Fetch ego neighborhood graph. */
export function fetchEgo(
  id: string,
  depth: number,
  cap = 150,
  options?: { scope?: GraphScope; vault?: 'project' | 'personal' },
): Promise<EgoGraph> {
  const params = new URLSearchParams({ depth: String(depth), cap: String(cap) });
  if (options?.scope) params.set('scope', options.scope);
  if (options?.vault) params.set('vault', options.vault);
  return getJson(`/api/ego/${encodeURIComponent(id)}?${params.toString()}`);
}

/** Fetch vault-wide graph. */
export function fetchGlobalGraph(options?: {
  cap?: number;
  project?: string;
  type?: string;
  scope?: GraphScope;
}): Promise<EgoGraph> {
  const params = new URLSearchParams();
  if (options?.cap != null) params.set('cap', String(options.cap));
  if (options?.project) params.set('project', options.project);
  if (options?.type) params.set('type', options.type);
  if (options?.scope) params.set('scope', options.scope);
  const qs = params.toString();
  return getJson(`/api/graph${qs ? `?${qs}` : ''}`);
}

/** Fetch ego-scoped health issues. */
export function fetchEgoHealth(
  id: string,
  depth: number,
  options?: { scope?: GraphScope; vault?: 'project' | 'personal' },
): Promise<{ focusId: string; issues: HealthIssue[]; byRule: Record<string, number> }> {
  const params = new URLSearchParams({ depth: String(depth) });
  if (options?.scope) params.set('scope', options.scope);
  if (options?.vault) params.set('vault', options.vault);
  return getJson(
    `/api/ego/${encodeURIComponent(id)}/health?${params.toString()}`,
  );
}

/** Vault-wide health summary (optional rule / severity filter). */
export function fetchHealth(options?: {
  rule?: string;
  severity?: string;
}): Promise<HealthSummary> {
  const params = new URLSearchParams();
  if (options?.rule) params.set('rule', options.rule);
  if (options?.severity) params.set('severity', options.severity);
  const qs = params.toString();
  return getJson(`/api/health${qs ? `?${qs}` : ''}`);
}

/** Vault status. */
export function fetchStatus(): Promise<VaultStatus> {
  return getJson('/api/status');
}

/** Asset detail. */
export function fetchAsset(
  id: string,
  options?: { scope?: GraphScope; vault?: 'project' | 'personal' },
): Promise<AssetDetail> {
  const params = new URLSearchParams();
  if (options?.scope) params.set('scope', options.scope);
  if (options?.vault) params.set('vault', options.vault);
  const qs = params.toString();
  return getJson(
    `/api/assets/${encodeURIComponent(id)}${qs ? `?${qs}` : ''}`,
  );
}

export interface CoverageSummary {
  project: string;
  topic?: string;
  complete: boolean;
  summary: string;
  nextActions: string[];
  issueCount: number;
  hubs: Array<{
    id: string;
    title: string;
    childCount: number;
    shallowCount: number;
  }>;
  shallow: Array<{ id: string; title: string; type: string; chars: number }>;
  duplicateOverviews: Array<{ title: string; ids: string[] }>;
}

/** Project/topic coverage vs catalog-only. */
export function fetchCoverage(options: {
  project: string;
  topic?: string;
  hubId?: string;
}): Promise<CoverageSummary> {
  const params = new URLSearchParams();
  params.set('project', options.project);
  if (options.topic) params.set('topic', options.topic);
  if (options.hubId) params.set('hubId', options.hubId);
  return getJson(`/api/coverage?${params.toString()}`);
}

export interface StatsReport {
  scope: 'project' | 'personal' | 'fusion';
  personalAvailable: boolean;
  totals: { assets: number };
  byType: Record<string, number>;
  byProject: Record<string, number>;
  recent: { d7: number; d30: number };
  health: { issueCount: number; byRule: Record<string, number> };
  pendingReview: { ingestDigest: number; experienceCandidates: number };
  recall: {
    windowHours?: number;
    totals?: { queries: number; search: number; pack: number; empty: number };
    bySource?: Record<string, number>;
    feedbackCount?: number;
    appliedRate?: number;
    unappliedFocusIds?: string[];
    causeBreakdown?: Record<string, number>;
    [k: string]: unknown;
  };
}

export interface IngestWatermarkInfo {
  sessionId: string;
  rawPath: string;
  size: number;
  lastMessageIdx: number;
  updatedAt: string;
}

export interface IngestReport {
  enabled: boolean;
  policy: string;
  schedule: string;
  lastRunAt: string | null;
  runs: { lastOk?: boolean; lastError?: string; lastSlot?: string } | null;
  today: { ingestedCount: number; candidateCount: number };
  sources: Array<{
    platform: string;
    glob: string;
    format: string;
    watermarks: IngestWatermarkInfo[];
  }>;
  degradedFromAuto: boolean;
}

export interface PluginsReport {
  platforms: Array<{
    id: string;
    label: string;
    kind: string;
    versionRange?: string;
    installed: boolean;
    detected: boolean;
    doctor: {
      ok: boolean;
      checks: Array<{ code: string; ok: boolean; message: string }>;
    };
  }>;
}

/** Fetch aggregated stats across vault scopes. */
export function fetchStats(
  scope: 'project' | 'personal' | 'fusion' = 'project',
  windowHours = 24,
): Promise<StatsReport> {
  return getJson(
    `/api/stats?scope=${encodeURIComponent(scope)}&windowHours=${windowHours}`,
  );
}

/** Fetch ingest pipeline status. */
export function fetchIngest(): Promise<IngestReport> {
  return getJson('/api/ingest');
}

/** Fetch platform inventory + lightweight doctor summary. */
export function fetchPlugins(): Promise<PluginsReport> {
  return getJson('/api/plugins');
}

export interface SearchQueryLogHit {
  id: string;
  score: number;
  matchedBy?: string[];
  title?: string;
  vault?: string;
  role?: 'focus' | 'alternative' | 'related' | 'facet' | 'result';
}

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

export interface SearchQueryLogEntry {
  id?: string;
  kind: 'search' | 'pack';
  query: string;
  project?: string;
  type?: string;
  limit?: number;
  resultCount: number;
  topHits: SearchQueryLogHit[];
  hits?: SearchQueryLogHit[];
  empty: boolean;
  latencyMs: number;
  source?: string;
  cacheHit?: boolean;
  focusId?: string | null;
  scope?: string;
  vaults?: string[];
  personalHitCount?: number;
  channels?: Record<string, number>;
  channelsByVault?: Record<string, Record<string, number>>;
  hints?: string[];
  assembly?: SearchQueryLogAssembly;
  timestamp: string;
}

/** List recent search/pack query logs. */
export function fetchSearchQueries(options?: {
  hours?: number;
  limit?: number;
  kind?: 'search' | 'pack';
}): Promise<{ count: number; queries: SearchQueryLogEntry[] }> {
  const params = new URLSearchParams();
  if (options?.hours) params.set('hours', String(options.hours));
  if (options?.limit) params.set('limit', String(options.limit));
  if (options?.kind) params.set('kind', options.kind);
  const qs = params.toString();
  return getJson(`/api/search-queries${qs ? `?${qs}` : ''}`);
}

/** Fetch one search/pack query log. */
export function fetchSearchQuery(id: string): Promise<SearchQueryLogEntry> {
  return getJson(`/api/search-queries/${encodeURIComponent(id)}`);
}
