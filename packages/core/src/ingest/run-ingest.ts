import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  KMindError,
  type KMindConfig,
  type IngestSource,
  type PlatformDescriptor,
} from '@kmind/shared';
import type { Vault } from '../storage/vault.js';
import {
  getIngestWatermark,
  upsertIngestWatermark,
} from './state.js';
import {
  evaluateSessionFilters,
  type FilterOptions,
} from './filters.js';
import {
  parseSessionByFormat,
  type ParseSessionOptions,
} from './parsers.js';
import { redactSecrets, summarizeRedactions } from './redact.js';
import { isAutoReviewPolicyDefined } from '../query/recall-gate.js';

export type IngestPolicy = 'off' | 'draft' | 'auto';

export interface IngestRunOptions {
  sources: IngestSource[];
  policy?: IngestPolicy;
  minMessages?: number;
  maxPerRun?: number;
  /** Required for policy=auto (else degrade to draft). */
  autoReview?: KMindConfig['ingest']['autoReview'];
  /** Vault config.ingest.enabled gate — caller decides; runIngest checks policy only. */
  homedir?: string;
  dryRun?: boolean;
  /** Injectable now for watermark timestamp (tests). */
  now?: Date;
}

export interface IngestItem {
  platform: string;
  sessionId: string;
  rawPath: string;
  messageCount: number;
  redactionHits: number;
  /**
   * 'draft' = candidate only; 'pending-review' = auto policy flagged the
   * candidate for review (NO actual LLM review happens in M2; a consumer in
   * M3 may turn pending-review into reviewed/published through real gates).
   */
  status: 'draft' | 'pending-review';
}

export interface IngestSkip {
  platform: string;
  sessionId: string;
  rawPath: string;
  reason: string;
}

export interface IngestReport {
  ran: boolean;
  effectivePolicy: IngestPolicy;
  degradedFromAuto?: boolean;
  degradeReason?: string;
  ingested: number;
  items: IngestItem[];
  skipped: IngestSkip[];
  lastRunAt?: string;
  redactionsSummary: string;
}

/**
 * Run one ingest pass over configured session sources.
 * - policy=off → report.ran=false, nothing scanned.
 * - policy=draft (default) → redact + write raw/sessions/ + audit/proposals/ingest-<date>.json candidate digest; never publishes.
 * - policy=auto → same as draft, plus requires ingest.autoReview policy; otherwise degrades to draft
 *   with degradedFromAuto=true (same valve semantics as organize). Auto-reviewed candidates
 *   are flagged status=auto-reviewed; publishing still respects compileSessions double gate.
 *
 * Idempotency: watermark key = `platform + sessionId`; a file whose size+mtime+lastMessageIdx
 * are unchanged is skipped; a session already ingested is never re-written.
 */
export async function runIngest(
  vault: Vault,
  options: IngestRunOptions,
): Promise<IngestReport> {
  const policy: IngestPolicy = options.policy ?? 'draft';
  if (policy === 'off') {
    return {
      ran: false,
      effectivePolicy: 'off',
      ingested: 0,
      items: [],
      skipped: [],
      redactionsSummary: '',
    };
  }

  const minMessages = options.minMessages ?? 4;
  const maxPerRun = options.maxPerRun ?? 20;
  const filterOptions: FilterOptions = {
    minMessages,
    maxRedactionHits: 8,
  };

  let effectivePolicy: IngestPolicy = policy;
  let degradedFromAuto: boolean | undefined;
  let degradeReason: string | undefined;
  if (
    policy === 'auto' &&
    !(options.autoReview && isAutoReviewPolicyDefined(options.autoReview))
  ) {
    effectivePolicy = 'draft';
    degradedFromAuto = true;
    degradeReason = 'ingest.autoReview not defined — degraded to draft';
  }

  const items: IngestItem[] = [];
  const skipped: IngestSkip[] = [];
  let redactionHitsTotal = 0;
  let nowIso = (options.now ?? new Date()).toISOString();

  for (const source of options.sources) {
    if (items.length >= maxPerRun) break;
    const files = await globFiles(source.glob, options.homedir);
    for (const file of files) {
      if (items.length >= maxPerRun) break;
      const sessionId = sessionIdFromPath(file);
      // I2: disambiguate same-named sessions from different source dirs by
      // including the path relative to the glob root in the identity.
      const relKey = relToGlobRoot(file, source.glob, options.homedir);

      // Watermark idempotency: skip if already ingested at this size+mtime.
      const watermark = await getIngestWatermark(
        vault,
        source.platform,
        sessionKey(sessionId, relKey),
      );
      if (watermark) {
        const stat = await safeStat(file);
        // I3: mtime equality is too brittle (1s resolution on ext4/HFS+).
        // Skip only when size matches AND mtime did not advance past the
        // recorded value — an append or in-place rewrite advances mtime.
        if (
          stat &&
          stat.size === watermark.size &&
          stat.size > 0 &&
          stat.mtime.getTime() <= new Date(watermark.mtime).getTime()
        ) {
          skipped.push({
            platform: source.platform,
            sessionId,
            rawPath: file,
            reason: 'watermark unchanged',
          });
          continue;
        }
      }

      let raw: string;
      try {
        raw = await readSessionText(file);
      } catch (err) {
        skipped.push({
          platform: source.platform,
          sessionId,
          rawPath: file,
          reason: `unreadable: ${err instanceof Error ? err.message : String(err)}`,
        });
        continue;
      }

      const record = parseSessionByFormat(source.format, raw, {
        sessionId,
        platform: source.platform,
        metadata: { path: file },
      } satisfies ParseSessionOptions);

      const filter = evaluateSessionFilters(record, filterOptions);
      if (filter.skip) {
        skipped.push({
          platform: source.platform,
          sessionId,
          rawPath: file,
          reason: filter.reason ?? 'filter',
        });
        continue;
      }
      redactionHitsTotal += filter.redactionHits;

      // Redact before landing in raw/.
      const redactedRaw = redactSessionText(raw);
      const identity = sessionKey(sessionId, relKey);
      const rawRel = relKey
        ? path.join(
            'sessions',
            source.platform,
            ...relKey.split(path.sep).filter(Boolean),
            `${sessionId}.jsonl`,
          )
        : path.join('sessions', source.platform, `${sessionId}.jsonl`);
      const rawAbs = path.join(vault.rawDir, rawRel);
      if (!options.dryRun) {
        await fs.mkdir(path.dirname(rawAbs), { recursive: true });
        await fs.writeFile(rawAbs, redactedRaw, 'utf8');
        // Sidecar trace: counts / tool names / timestamps only — no payloads,
        // so it needs no redaction. Same relative layout as the raw jsonl.
        if (record.trace) {
          const traceAbs = rawAbs.replace(/\.jsonl$/, '.trace.json');
          await fs.writeFile(
            traceAbs,
            `${JSON.stringify(record.trace, null, 2)}\n`,
            'utf8',
          );
        }
      }

      const statNow = await safeStat(file);
      if (!options.dryRun) {
        await upsertIngestWatermark(
          vault,
          {
            platform: source.platform,
            sessionId: identity,
            rawPath: rawAbs,
            size: statNow?.size ?? 0,
            mtime: statNow?.mtime.toISOString() ?? nowIso,
            lastMessageIdx: record.messages.length - 1,
            updatedAt: nowIso,
          },
          { touchLastRun: true, now: options.now },
        );
        nowIso = new Date().toISOString();
      }

      items.push({
        platform: source.platform,
        sessionId: identity,
        rawPath: rawAbs,
        messageCount: record.messages.length,
        redactionHits: filter.redactionHits,
        status: effectivePolicy === 'auto' ? 'pending-review' : 'draft',
      });
    }
  }

  if (items.length > 0 && !options.dryRun) {
    await writeIngestDigest(vault, items, nowIso);
  }

  return {
    ran: true,
    effectivePolicy,
    ...(degradedFromAuto === true
      ? { degradedFromAuto, degradeReason }
      : { degradedFromAuto: false }),
    ingested: items.length,
    items,
    skipped,
    lastRunAt: options.dryRun ? undefined : nowIso,
    redactionsSummary:
      summarizeRedactions({ total: redactionHitsTotal } as never) ||
      `total:${redactionHitsTotal}`,
  };
}

/** Options for descriptor-driven session ingest (see `ingestAllSessions`). */
export interface IngestAllSessionsOptions {
  /** Platform descriptors; only entries with non-empty `sessions` are used. */
  descriptors: PlatformDescriptor[];
  policy?: IngestPolicy;
  minMessages?: number;
  maxPerRun?: number;
  autoReview?: KMindConfig['ingest']['autoReview'];
  /** Test hook: expand `~` globs against this home instead of os.homedir(). */
  homedir?: string;
  dryRun?: boolean;
  now?: Date;
}

/**
 * Ingest sessions declared by platform descriptors (registry-driven capture).
 * Maps every `descriptor.sessions` entry to an IngestSource (`platform` =
 * descriptor id) and delegates to `runIngest`, so watermark idempotency,
 * redaction and `.trace.json` sidecars behave exactly like config sources.
 * Descriptors without sessions contribute nothing; an empty result is a
 * no-op report (policy=draft default), never an error.
 */
export async function ingestAllSessions(
  vault: Vault,
  options: IngestAllSessionsOptions,
): Promise<IngestReport> {
  const sources: IngestSource[] = [];
  for (const descriptor of options.descriptors) {
    for (const session of descriptor.sessions ?? []) {
      sources.push({
        platform: descriptor.id,
        glob: session.glob,
        format: session.format,
      });
    }
  }
  if (sources.length === 0) {
    return {
      ran: false,
      effectivePolicy: options.policy ?? 'draft',
      ingested: 0,
      items: [],
      skipped: [],
      redactionsSummary: '',
    };
  }
  return runIngest(vault, {
    sources,
    policy: options.policy,
    minMessages: options.minMessages,
    maxPerRun: options.maxPerRun,
    autoReview: options.autoReview,
    homedir: options.homedir,
    dryRun: options.dryRun,
    now: options.now,
  });
}

/** Write daily candidate digest under audit/proposals/ingest-<date>.json. */
async function writeIngestDigest(
  vault: Vault,
  items: IngestItem[],
  nowIso: string,
): Promise<void> {
  const date = nowIso.slice(0, 10).replace(/-/g, '');
  const dir = path.join(vault.auditDir, 'proposals');
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, `ingest-${date}.json`);
  let digest: { version: string; items: IngestItem[] };
  try {
    const existing = JSON.parse(await fs.readFile(file, 'utf8')) as {
      version: string;
      items: IngestItem[];
    };
    digest = { version: '1', items: existing.items };
  } catch {
    digest = { version: '1', items: [] };
  }
  for (const item of items) {
    if (!digest.items.some((x) => x.rawPath === item.rawPath)) {
      digest.items.push(item);
    }
  }
  await fs.writeFile(file, `${JSON.stringify(digest, null, 2)}\n`, 'utf8');
}

/** Redact each JSONL line's content (keep JSON structure, replace secrets). */
function redactSessionText(raw: string): string {
  return raw
    .split('\n')
    .map((line) => {
      if (!line.trim()) return line;
      try {
        const obj = JSON.parse(line) as Record<string, unknown>;
        // Recursively redact every string leaf (content/text/toolInput/toolOutput).
        redactJsonLeaves(obj);
        return JSON.stringify(obj);
      } catch {
        // Non-JSON line: redact inline as best effort.
        return redactSecrets(line).text;
      }
    })
    .join('\n');
}

/**
 * Walk a JSON object and replace secrets in every string leaf (including
 * nested toolInput/toolOutput payloads). Mutates in place.
 */
function redactJsonLeaves(node: unknown): void {
  if (Array.isArray(node)) {
    for (const item of node) redactJsonLeaves(item);
    return;
  }
  if (node && typeof node === 'object') {
    for (const key of Object.keys(node as Record<string, unknown>)) {
      const value = (node as Record<string, unknown>)[key];
      if (typeof value === 'string') {
        (node as Record<string, unknown>)[key] = redactSecrets(value).text;
      } else if (value && typeof value === 'object') {
        redactJsonLeaves(value);
      }
    }
  }
}

/** Expand `~` and glob the session directory (recursive; JSONL + zstd). */
async function globFiles(glob: string, homedir?: string): Promise<string[]> {
  const home = homedir ?? os.homedir();
  const expanded = expandTilde(glob, home);
  const star = expanded.indexOf('*');
  const root =
    star >= 0
      ? expanded.slice(0, expanded.lastIndexOf('/', star))
      : path.dirname(expanded);
  const out: string[] = [];
  const ext = path.extname(expanded).replace('.', '');
  if (!(await pathExists(root))) return out;
  await walk(root, (p) => {
    if (ext && !p.endsWith(`.${ext}`)) return;
    if (isSessionFile(p)) out.push(p);
  });
  return out.sort();
}

/**
 * Directory prefix of a glob (everything before the first `*`), used to
 * compute a session's path relative to its source root.
 */
function globRoot(glob: string, homedir?: string): string {
  const home = homedir ?? os.homedir();
  const expanded = expandTilde(glob, home);
  const star = expanded.indexOf('*');
  return star >= 0
    ? expanded.slice(0, expanded.lastIndexOf('/', star))
    : path.dirname(expanded);
}

/**
 * Stable per-source identity suffix: the file path relative to the glob root.
 * Same-named sessions in different directories get distinct keys and raw
 * paths, so one never overwrites the other (I2).
 */
function relToGlobRoot(file: string, glob: string, homedir?: string): string {
  const root = globRoot(glob, homedir);
  const rel = path.relative(root, file);
  return path.dirname(rel) === '.' ? '' : path.dirname(rel);
}

/**
 * Watermark + item identity: `${sessionId}` when the session sits at the
 * glob root, `${dir}/${sessionId}` when nested (this is the raw path key too).
 * When the relative dir already ends with the sessionId (dsh layout
 * `proj/session-abc/session-abc`), the duplicate tail is dropped.
 */
function sessionKey(sessionId: string, relKey: string): string {
  if (!relKey) return sessionId;
  const parts = relKey.split(path.sep);
  if (parts[parts.length - 1] === sessionId) parts.pop();
  return parts.length ? [...parts, sessionId].join(path.sep) : sessionId;
}

function isSessionFile(p: string): boolean {
  return (
    p.endsWith('.jsonl') ||
    p.endsWith('.json') ||
    p.endsWith('.jsonl.zstd') ||
    p.endsWith('.json.zstd') ||
    p.endsWith('.zstd')
  );
}

/**
 * Stable session id for a transcript path. dsh stores
 * `sessions/<slug>/session-<uuid>/session.v4.jsonl.zstd` — the directory carries
 * the identity, not the file name.
 */
export function sessionIdFromPath(file: string): string {
  const base = path.basename(file).replace(/\.zstd$/i, '');
  const stem = base.replace(/\.(jsonl|json|ndjson)$/i, '');
  if (/^session(\.v\d+)?$/i.test(stem)) return path.basename(path.dirname(file));
  return stem;
}

/**
 * Read a transcript, transparently decompressing zstd (dsh sessions).
 * zstd support requires Node >= 22.15 (`zlib.zstdDecompressSync`).
 *
 * dsh appends one zstd frame per event batch, so a session file holds many
 * concatenated frames; `zstdDecompressSync` only decodes the first one, hence
 * we walk the frame table (RFC 8878) and decode each frame separately.
 */
export async function readSessionText(file: string): Promise<string> {
  const buf = await fs.readFile(file);
  if (!file.toLowerCase().endsWith('.zstd')) return buf.toString('utf8');
  const fn = (
    zlib as unknown as { zstdDecompressSync?: (input: Buffer) => Buffer }
  ).zstdDecompressSync;
  if (!fn) {
    throw new KMindError('zstd sessions unsupported by this Node runtime', {
      category: 'ADAPTER_ERROR',
      severity: 'medium',
      retryable: false,
      suggestion: 'Upgrade Node.js to >= 22.15 (zlib zstd) and re-run kmind ingest',
    });
  }
  return decompressZstdFrames(buf, fn);
}

const ZSTD_MAGIC = 0xfd2fb528;

/**
 * Decompress every concatenated zstd frame in `buf`.
 * Falls back to a single decode when the first bytes are not a frame header.
 */
function decompressZstdFrames(
  buf: Buffer,
  fn: (input: Buffer) => Buffer,
): string {
  const parts: Buffer[] = [];
  let offset = 0;
  while (offset < buf.length) {
    const len = zstdFrameLength(buf, offset);
    if (len <= 0) {
      // Unknown trailing bytes: decode the remainder as a whole (best effort).
      parts.push(fn(buf.subarray(offset)));
      break;
    }
    parts.push(fn(buf.subarray(offset, offset + len)));
    offset += len;
  }
  if (parts.length === 0) return fn(buf).toString('utf8');
  return Buffer.concat(parts).toString('utf8');
}

/**
 * Byte length of the zstd frame starting at `start`, or -1 when `start` does
 * not hold a valid frame header (RFC 8878 §3.1).
 */
function zstdFrameLength(buf: Buffer, start: number): number {
  if (start + 5 > buf.length) return -1;
  if (buf.readUInt32LE(start) !== ZSTD_MAGIC) return -1;
  const fhd = buf[start + 4]!;
  const fcsFlag = fhd >> 6;
  const singleSegment = (fhd >> 5) & 1;
  const checksum = (fhd >> 2) & 1;
  const dictIdFlag = fhd & 3;

  let p = start + 5;
  if (!singleSegment) p += 1; // Window_Descriptor
  p += [0, 1, 2, 4][dictIdFlag]!;
  const fcsLen = fcsFlag === 0
    ? singleSegment
      ? 1
      : 0
    : [0, 2, 4, 8][fcsFlag]!;
  p += fcsLen;
  if (p > buf.length) return -1;

  for (;;) {
    if (p + 3 > buf.length) return -1;
    const header = buf[p]! | (buf[p + 1]! << 8) | (buf[p + 2]! << 16);
    p += 3;
    const last = header & 1;
    const blockType = (header >> 1) & 3;
    const blockSize = header >>> 3;
    p += blockType === 1 ? 1 : blockSize; // RLE block stores a single byte
    if (p > buf.length) return -1;
    if (last) break;
  }
  if (checksum) p += 4;
  return p - start;
}

async function walk(
  dir: string,
  onFile: (p: string) => void,
): Promise<void> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await walk(full, onFile);
    else if (e.isFile()) onFile(full);
  }
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function safeStat(p: string): Promise<{ size: number; mtime: Date } | null> {
  try {
    const s = await fs.stat(p);
    return { size: s.size, mtime: s.mtime };
  } catch {
    return null;
  }
}

function expandTilde(input: string, home: string): string {
  const t = input.trim();
  if (t === '~') return home;
  if (t.startsWith('~/') || t.startsWith('~\\')) return path.join(home, t.slice(2));
  return path.resolve(t);
}
