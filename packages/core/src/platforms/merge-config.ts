import { promises as fs } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { KMindError, type PlatformDescriptor } from '@kmind/shared';
import { expandUserPath, type HomedirOptions } from './paths.js';

export const KMIND_SERVER_KEY = 'kmind';

export interface McpServerEntry {
  command?: string;
  args?: string[];
  url?: string;
  [key: string]: unknown;
}

export interface MergeMcpOptions extends HomedirOptions {
  serverEntry: McpServerEntry;
  /** When true, compute result without writing. */
  dryRun?: boolean;
  serverKey?: string;
  /** Repo root used to resolve `install.projectMcpConfigPath`. */
  repoRoot?: string;
  /** Explicit target (loop caller resolves via `resolveInstallTargets`). */
  targetPath?: string;
  /**
   * True when the ledger records this key as kmind-written at this target:
   * a differing existing entry is rewritten instead of skipped (self-heal).
   * Foreign (user/bundle) registrations are still never clobbered.
   */
  overwriteManaged?: boolean;
}

/** One MCP config file to write, with its scope. */
export interface InstallTarget {
  path: string;
  /** `global` = machine-wide agent config; `project` = repo-local config. */
  scope: 'global' | 'project';
}

/**
 * Resolve all MCP config targets for a descriptor: global home path first,
 * then repo-relative project path (only when `repoRoot` is provided).
 * Project-only descriptors (e.g. claude-code `.mcp.json`) yield [] without repoRoot.
 * When both scopes resolve to the same file, the project scope wins (the file
 * lives inside the repo and must pin the project vault).
 * `clientRoots` descriptors with a global path skip the project target.
 * Set `clientRoots` only when every client of that platform sends roots.
 */
export function resolveInstallTargets(
  descriptor: PlatformDescriptor,
  options: HomedirOptions & { repoRoot?: string } = {},
): InstallTarget[] {
  const out: InstallTarget[] = [];
  if (descriptor.install.mcpConfigPath) {
    out.push({
      path: expandUserPath(descriptor.install.mcpConfigPath, options),
      scope: 'global',
    });
  }
  const p = projectMcpTargetPath(descriptor, options.repoRoot);
  if (p && !skipsProjectTarget(descriptor)) {
    const existing = out.find((t) => t.path === p);
    if (existing) existing.scope = 'project';
    else out.push({ path: p, scope: 'project' });
  }
  return out;
}

/** Absolute repo-local MCP config path, or null without repoRoot / project path. */
export function projectMcpTargetPath(
  descriptor: PlatformDescriptor,
  repoRoot?: string,
): string | null {
  if (!descriptor.install.projectMcpConfigPath || !repoRoot) return null;
  return path.join(path.resolve(repoRoot), descriptor.install.projectMcpConfigPath);
}

/** Global entry follows client roots, so a project-level kmind entry is redundant. Only safe when every client sends roots. */
export function skipsProjectTarget(descriptor: PlatformDescriptor): boolean {
  return Boolean(descriptor.install.clientRoots && descriptor.install.mcpConfigPath);
}

export interface MergeMcpResult {
  targetPath: string;
  bakPath: string | null;
  skippedDuplicate: boolean;
  wrote: boolean;
  keysWritten: string[];
  content: Record<string, unknown>;
}

/**
 * Merge a kmind MCP server entry into the platform config file.
 * Backs up to `<file>.kmind.bak` before first write in a run.
 */
export async function mergePlatformMcpConfig(
  descriptor: PlatformDescriptor,
  options: MergeMcpOptions,
): Promise<MergeMcpResult> {
  const serverKey = options.serverKey ?? KMIND_SERVER_KEY;
  const mcpKeyPath = descriptor.install.mcpKeyPath;
  if (!mcpKeyPath) {
    throw new KMindError('mcpKeyPath is required for config-inject', {
      category: 'CONFIG_ERROR',
      severity: 'high',
      retryable: false,
      suggestion: 'Fix the platform descriptor (`install.mcpKeyPath`)',
    });
  }
  const targetPath =
    options.targetPath ??
    (descriptor.install.mcpConfigPath
      ? expandUserPath(descriptor.install.mcpConfigPath, options)
      : resolveInstallTargets(descriptor, options)[0]?.path);
  if (!targetPath) {
    throw new KMindError(`No MCP config target for platform ${descriptor.id}`, {
      category: 'CONFIG_ERROR',
      severity: 'high',
      retryable: false,
      suggestion:
        'Pass repoRoot for project-level descriptors or add install.mcpConfigPath',
    });
  }
  const keyPath = [...mcpKeyPath, serverKey];
  const bakPath = `${targetPath}.kmind.bak`;

  if (descriptor.install.format === 'toml') {
    return mergeTomlMcpSection(targetPath, keyPath, options);
  }

  let existing: Record<string, unknown> = {};
  let hadFile = false;
  try {
    const raw = await fs.readFile(targetPath, 'utf8');
    hadFile = true;
    existing = parseConfig(raw, descriptor.install.format);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new KMindError(`Failed to read MCP config: ${targetPath}`, {
        category: 'CONFIG_ERROR',
        severity: 'high',
        retryable: true,
        suggestion: 'Fix file permissions or JSON/YAML syntax',
        cause: err,
      });
    }
  }

  const current = getAtPath(existing, mcpKeyPath);
  if (
    current &&
    typeof current === 'object' &&
    !Array.isArray(current) &&
    serverKey in (current as Record<string, unknown>)
  ) {
    const prev = (current as Record<string, unknown>)[serverKey];
    if (deepEqual(prev, options.serverEntry)) {
      return {
        targetPath,
        bakPath: hadFile ? bakPath : null,
        skippedDuplicate: true,
        wrote: false,
        keysWritten: keyPath,
        content: existing,
      };
    }
    // Differing value: only rewrite when the ledger proves kmind wrote this
    // key (self-heal stale pins). A user/bundle registration is still never
    // clobbered (plan: 不重复注册).
    if (!options.overwriteManaged) {
      return {
        targetPath,
        bakPath: hadFile ? bakPath : null,
        skippedDuplicate: true,
        wrote: false,
        keysWritten: keyPath,
        content: existing,
      };
    }
  }

  const next = setAtPath(existing, keyPath, options.serverEntry);

  if (options.dryRun) {
    return {
      targetPath,
      bakPath: null,
      skippedDuplicate: false,
      wrote: false,
      keysWritten: keyPath,
      content: next,
    };
  }

  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  if (hadFile) {
    try {
      await fs.copyFile(targetPath, bakPath);
    } catch (err) {
      throw new KMindError(`Failed to backup MCP config: ${bakPath}`, {
        category: 'CONFIG_ERROR',
        severity: 'high',
        retryable: true,
        suggestion: 'Ensure the directory is writable',
        cause: err,
      });
    }
  }

  const serialized = serializeConfig(next, descriptor.install.format);
  await fs.writeFile(targetPath, serialized, 'utf8');

  return {
    targetPath,
    bakPath: hadFile ? bakPath : null,
    skippedDuplicate: false,
    wrote: true,
    keysWritten: keyPath,
    content: next,
  };
}

/**
 * Remove only the keys listed in `keysWritten` (path segments to leaf).
 */
export async function removeMcpKeys(
  targetPath: string,
  format: PlatformDescriptor['install']['format'],
  keysWritten: string[],
  options: { dryRun?: boolean } = {},
): Promise<{ wrote: boolean; content: Record<string, unknown> }> {
  if (format === 'toml') {
    const wrote = await removeTomlSection(
      targetPath,
      keysWritten.join('.'),
      options,
    );
    return { wrote, content: {} };
  }
  let existing: Record<string, unknown> = {};
  try {
    const raw = await fs.readFile(targetPath, 'utf8');
    existing = parseConfig(raw, format);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { wrote: false, content: {} };
    }
    throw err;
  }

  const next = deleteAtPath(existing, keysWritten);
  if (options.dryRun) {
    return { wrote: false, content: next };
  }
  await fs.writeFile(targetPath, serializeConfig(next, format), 'utf8');
  return { wrote: true, content: next };
}

/** One Cordis loader entry (`{ id, name, config }`). */
export interface CordisEntry {
  id: string;
  name: string;
  config: Record<string, unknown>;
}

/** `config` payload of a Cordis MCP-client entry. */
export interface CordisServerConfig {
  serverName: string;
  transport: 'stdio' | 'streamable-http';
  command?: string;
  args?: string[];
  url?: string;
  /** Abort the agent startup when the MCP server cannot start. */
  failOnStartupError?: boolean;
  [key: string]: unknown;
}

export interface MergeCordisOptions extends HomedirOptions {
  entryId: string;
  pluginName: string;
  serverConfig: CordisServerConfig;
  dryRun?: boolean;
  /**
   * True when the ledger records this entry id as kmind-written: a differing
   * existing entry is replaced in place instead of skipped (self-heal).
   */
  overwriteManaged?: boolean;
}

export interface MergeCordisResult {
  targetPath: string;
  bakPath: string | null;
  skippedDuplicate: boolean;
  /** True when the existing entry is byte-identical to the desired one. */
  identical?: boolean;
  wrote: boolean;
  /** Ledger marker (`id:<entryId>`) so uninstall needs no descriptor. */
  keysWritten: string[];
  entryId: string;
}

/** Build the ledger marker for a Cordis patch entry. */
export function cordisLedgerKey(entryId: string): string {
  return `id:${entryId}`;
}

/**
 * Extract the entry id from ledger keys (`['id:mcp-kmind']` → `mcp-kmind`).
 */
export function parseCordisLedgerKey(keys: string[]): string | undefined {
  const hit = keys.find((k) => k.startsWith('id:'));
  return hit ? hit.slice(3) : undefined;
}

/**
 * Append a KMind MCP-client entry to a Cordis patch file (top-level YAML array).
 * Preserves existing entries and comments; backs up to `<file>.kmind.bak`.
 * Idempotent: an existing entry with the same id is never clobbered.
 */
export async function mergeCordisPatchConfig(
  descriptor: PlatformDescriptor,
  options: MergeCordisOptions,
): Promise<MergeCordisResult> {
  const targetPath = expandUserPath(descriptor.install.mcpConfigPath!, options);
  const bakPath = `${targetPath}.kmind.bak`;
  const keysWritten = [cordisLedgerKey(options.entryId)];
  const entry: CordisEntry = {
    id: options.entryId,
    name: options.pluginName,
    config: { ...options.serverConfig },
  };

  const { doc, hadFile } = await readCordisPatchDoc(targetPath);
  const seq = doc.contents as YAML.YAMLSeq;
  const existingIdx = seq.items.findIndex(
    (item) => YAML.isMap(item) && String(item.get('id') ?? '') === options.entryId,
  );
  if (existingIdx >= 0) {
    const existing = seq.items[existingIdx];
    const same = deepEqual(
      YAML.isMap(existing) ? existing.toJSON() : existing,
      entry,
    );
    // Differing entry: replace in place only when kmind owns it (ledger),
    // otherwise never clobber a user/bundle registration.
    if (same || !options.overwriteManaged) {
      return {
        targetPath,
        bakPath: hadFile ? bakPath : null,
        skippedDuplicate: true,
        identical: same,
        wrote: false,
        keysWritten,
        entryId: options.entryId,
      };
    }
    if (options.dryRun) {
      return {
        targetPath,
        bakPath: null,
        skippedDuplicate: false,
        wrote: false,
        keysWritten,
        entryId: options.entryId,
      };
    }
    if (hadFile) {
      try {
        await fs.copyFile(targetPath, bakPath);
      } catch (err) {
        throw new KMindError(`Failed to backup Cordis patch: ${bakPath}`, {
          category: 'CONFIG_ERROR',
          severity: 'high',
          retryable: true,
          suggestion: 'Ensure the directory is writable',
          cause: err,
        });
      }
    }
    seq.items[existingIdx] = doc.createNode(entry);
    await fs.writeFile(targetPath, String(doc), 'utf8');
    return {
      targetPath,
      bakPath,
      skippedDuplicate: false,
      wrote: true,
      keysWritten,
      entryId: options.entryId,
    };
  }

  if (options.dryRun) {
    return {
      targetPath,
      bakPath: null,
      skippedDuplicate: false,
      wrote: false,
      keysWritten,
      entryId: options.entryId,
    };
  }

  seq.items.push(doc.createNode(entry));
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  if (hadFile) {
    try {
      await fs.copyFile(targetPath, bakPath);
    } catch (err) {
      throw new KMindError(`Failed to backup Cordis patch: ${bakPath}`, {
        category: 'CONFIG_ERROR',
        severity: 'high',
        retryable: true,
        suggestion: 'Ensure the directory is writable',
        cause: err,
      });
    }
  }
  await fs.writeFile(targetPath, String(doc), 'utf8');

  return {
    targetPath,
    bakPath: hadFile ? bakPath : null,
    skippedDuplicate: false,
    wrote: true,
    keysWritten,
    entryId: options.entryId,
  };
}

/**
 * Remove one Cordis patch entry by id, keeping every other entry and comment.
 */
export async function removeCordisPatchEntry(
  targetPath: string,
  entryId: string,
  options: { dryRun?: boolean } = {},
): Promise<{ wrote: boolean }> {
  const { doc, hadFile } = await readCordisPatchDoc(targetPath);
  if (!hadFile) return { wrote: false };
  const seq = doc.contents as YAML.YAMLSeq;
  const before = seq.items.length;
  seq.items = seq.items.filter(
    (item) => !(YAML.isMap(item) && String(item.get('id') ?? '') === entryId),
  );
  if (seq.items.length === before) return { wrote: false };
  if (options.dryRun) return { wrote: false };
  await fs.writeFile(targetPath, String(doc), 'utf8');
  return { wrote: true };
}

/** True when the patch file already contains the given entry id. */
export async function cordisPatchHasEntry(
  targetPath: string,
  entryId: string,
): Promise<boolean> {
  try {
    const { doc } = await readCordisPatchDoc(targetPath);
    const seq = doc.contents as YAML.YAMLSeq;
    return seq.items.some(
      (item) => YAML.isMap(item) && String(item.get('id') ?? '') === entryId,
    );
  } catch {
    return false;
  }
}

/**
 * Read a Cordis patch file as a YAML document whose contents are a sequence.
 * Missing file → empty sequence document. Non-array contents are rejected.
 */
async function readCordisPatchDoc(
  targetPath: string,
): Promise<{ doc: YAML.Document.Parsed; hadFile: boolean }> {
  let raw = '';
  let hadFile = false;
  try {
    raw = await fs.readFile(targetPath, 'utf8');
    hadFile = true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new KMindError(`Failed to read Cordis patch: ${targetPath}`, {
        category: 'CONFIG_ERROR',
        severity: 'high',
        retryable: true,
        suggestion: 'Fix file permissions or YAML syntax',
        cause: err,
      });
    }
  }

  const doc = YAML.parseDocument(raw);
  if (doc.errors.length > 0) {
    throw new KMindError(`Invalid YAML in Cordis patch: ${targetPath}`, {
      category: 'CONFIG_ERROR',
      severity: 'high',
      retryable: false,
      suggestion: 'Fix the YAML syntax, then re-run kmind plugin install',
    });
  }
  if (!doc.contents) {
    doc.contents = doc.createNode([]) as unknown as YAML.Document.Parsed['contents'];
  } else if (!YAML.isSeq(doc.contents)) {
    throw new KMindError(
      `Cordis patch must be a top-level YAML array: ${targetPath}`,
      {
        category: 'CONFIG_ERROR',
        severity: 'medium',
        retryable: false,
        suggestion:
          'Keep the patch file as a `- id: ...` list; do not wrap it in a mapping',
      },
    );
  }
  return { doc, hadFile };
}

/**
 * Parse platform config text.
 */
export function parseConfig(
  raw: string,
  format: PlatformDescriptor['install']['format'],
): Record<string, unknown> {
  if (format === 'yaml') {
    const parsed = YAML.parse(raw) ?? {};
    if (typeof parsed !== 'object' || Array.isArray(parsed) || parsed === null) {
      throw new KMindError('YAML MCP config must be a mapping', {
        category: 'CONFIG_ERROR',
        severity: 'medium',
        retryable: false,
        suggestion: 'Fix the config file to be a YAML object',
      });
    }
    return parsed as Record<string, unknown>;
  }
  const jsonText = format === 'jsonc' ? stripJsonc(raw) : raw;
  const parsed = JSON.parse(jsonText) as unknown;
  if (typeof parsed !== 'object' || Array.isArray(parsed) || parsed === null) {
    throw new KMindError('JSON MCP config must be an object', {
      category: 'CONFIG_ERROR',
      severity: 'medium',
      retryable: false,
      suggestion: 'Fix the config file to be a JSON object',
    });
  }
  return parsed as Record<string, unknown>;
}

/**
 * Serialize platform config.
 */
export function serializeConfig(
  value: Record<string, unknown>,
  format: PlatformDescriptor['install']['format'],
): string {
  if (format === 'yaml') {
    return YAML.stringify(value);
  }
  return `${JSON.stringify(value, null, 2)}\n`;
}

function stripJsonc(input: string): string {
  // Remove /* */ then // comments (not inside strings — good enough for MCP configs).
  return input
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

function getAtPath(
  obj: Record<string, unknown>,
  keyPath: string[],
): unknown {
  let cur: unknown = obj;
  for (const key of keyPath) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

function setAtPath(
  obj: Record<string, unknown>,
  keyPath: string[],
  value: unknown,
): Record<string, unknown> {
  const root = structuredClone(obj);
  let cur: Record<string, unknown> = root;
  for (let i = 0; i < keyPath.length - 1; i++) {
    const key = keyPath[i]!;
    const next = cur[key];
    if (!next || typeof next !== 'object' || Array.isArray(next)) {
      cur[key] = {};
    }
    cur = cur[key] as Record<string, unknown>;
  }
  cur[keyPath[keyPath.length - 1]!] = value;
  return root;
}

function deleteAtPath(
  obj: Record<string, unknown>,
  keyPath: string[],
): Record<string, unknown> {
  if (keyPath.length === 0) return obj;
  const root = structuredClone(obj);
  let cur: Record<string, unknown> = root;
  for (let i = 0; i < keyPath.length - 1; i++) {
    const key = keyPath[i]!;
    const next = cur[key];
    if (!next || typeof next !== 'object' || Array.isArray(next)) {
      return root;
    }
    cur = next as Record<string, unknown>;
  }
  delete cur[keyPath[keyPath.length - 1]!];
  return root;
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/* ------------------------------------------------------------------ *
 * TOML support (Codex `config.toml` and friends).
 * Text-level section ops only — never re-serializes the whole document,
 * so user comments and unrelated tables survive byte-for-byte.
 * ------------------------------------------------------------------ */

/** True when the TOML text already declares `[sectionName]`. */
export function tomlHasSection(raw: string, sectionName: string): boolean {
  const re = new RegExp(`^\\[${escapeRe(sectionName)}\\]\\s*$`, 'm');
  return re.test(raw);
}

/** Body lines of `[sectionName]` (up to the next table header), or null. */
export function tomlSectionText(raw: string, sectionName: string): string | null {
  const lines = raw.split('\n');
  const headerRe = new RegExp(`^\\[${escapeRe(sectionName)}\\]\\s*$`);
  const start = lines.findIndex((l) => headerRe.test(l));
  if (start === -1) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\[/.test(lines[i]!)) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end).join('\n');
}

/** Split a comma list at top level (quotes/brackets respected). */
function splitTopLevel(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let inStr = false;
  let cur = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inStr) {
      cur += ch;
      if (ch === '"' && text[i - 1] !== '\\') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      cur += ch;
    } else if (ch === '[' || ch === '{') {
      depth += 1;
      cur += ch;
    } else if (ch === ']' || ch === '}') {
      depth -= 1;
      cur += ch;
    } else if (ch === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim().length > 0) out.push(cur.trim());
  return out;
}

/** Parse a simple TOML value (string / number / bool / array). */
function parseTomlValue(text: string): unknown {
  const t = text.trim().replace(/,\s*$/, '');
  if (t.startsWith('[')) {
    const inner = t.slice(1, t.lastIndexOf(']')).trim();
    return inner.length === 0 ? [] : splitTopLevel(inner).map(parseTomlValue);
  }
  if (t.startsWith('"')) {
    try {
      return JSON.parse(t);
    } catch {
      return t.slice(1, -1);
    }
  }
  if (t === 'true') return true;
  if (t === 'false') return false;
  const n = Number(t);
  return t.length > 0 && Number.isFinite(n) ? n : t;
}

/**
 * True when the section body already declares every entry key with the same
 * value (formatting-insensitive comparison of command/args/url).
 */
export function tomlSectionMatchesEntry(
  sectionText: string,
  entry: Record<string, unknown>,
): boolean {
  for (const [key, want] of Object.entries(entry)) {
    if (want === undefined) continue;
    const m = sectionText.match(
      new RegExp(`^${escapeRe(key)}\\s*=\\s*(.+)$`, 'm'),
    );
    if (!m) return false;
    const got = parseTomlValue(m[1]!);
    if (JSON.stringify(got) !== JSON.stringify(want)) return false;
  }
  return true;
}

/** Replace the `[sectionName]` block (header + body) with `replacement`. */
export function replaceTomlSection(
  raw: string,
  sectionName: string,
  replacement: string,
): string {
  const lines = raw.split('\n');
  const headerRe = new RegExp(`^\\[${escapeRe(sectionName)}\\]\\s*$`);
  const start = lines.findIndex((l) => headerRe.test(l));
  if (start === -1) return raw;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\[/.test(lines[i]!)) {
      end = i;
      break;
    }
  }
  while (end > start + 1 && lines[end - 1]!.trim() === '') end -= 1;
  const kept = [...lines.slice(0, start), ...lines.slice(end)];
  const head = kept.slice(0, start).join('\n').replace(/\s*$/, '');
  const tail = kept.slice(start).join('\n').replace(/^\s*\n/, '');
  const body = `${replacement.replace(/\n$/, '')}\n`;
  if (head.length === 0) return tail.length === 0 ? body : `${body}\n${tail}`;
  if (tail.length === 0) return `${head}\n\n${body}`;
  return `${head}\n\n${body}\n${tail}`;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Serialize one TOML value (strings/numbers/booleans/arrays/inline tables). */
function tomlValue(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(tomlValue).join(', ')}]`;
  }
  if (value && typeof value === 'object') {
    const parts = Object.entries(value).map(
      ([k, v]) => `${k} = ${tomlValue(v)}`,
    );
    return `{ ${parts.join(', ')} }`;
  }
  throw new KMindError(`Unsupported TOML value: ${String(value)}`, {
    category: 'CONFIG_ERROR',
    severity: 'medium',
    retryable: false,
    suggestion: 'Use string/number/boolean/array/object in the MCP entry',
  });
}

function renderTomlSection(
  sectionName: string,
  entry: Record<string, unknown>,
): string {
  const lines = [`[${sectionName}]`];
  for (const [k, v] of Object.entries(entry)) {
    if (v === undefined) continue;
    lines.push(`${k} = ${tomlValue(v)}`);
  }
  return `${lines.join('\n')}\n`;
}

async function mergeTomlMcpSection(
  targetPath: string,
  keyPath: string[],
  options: MergeMcpOptions,
): Promise<MergeMcpResult> {
  const sectionName = keyPath.join('.');
  const bakPath = `${targetPath}.kmind.bak`;

  let raw = '';
  let hadFile = false;
  try {
    raw = await fs.readFile(targetPath, 'utf8');
    hadFile = true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new KMindError(`Failed to read MCP config: ${targetPath}`, {
        category: 'CONFIG_ERROR',
        severity: 'high',
        retryable: true,
        suggestion: 'Fix file permissions or TOML syntax',
        cause: err,
      });
    }
  }

  if (tomlHasSection(raw, sectionName)) {
    const sectionText = tomlSectionText(raw, sectionName) ?? '';
    // Managed + stale (e.g. an old `--vault` pin): rewrite the section.
    // Anything else keeps the 不重复注册 rule — never touch existing sections.
    const stale =
      options.overwriteManaged === true &&
      !tomlSectionMatchesEntry(sectionText, options.serverEntry);
    if (!stale) {
      return {
        targetPath,
        bakPath: hadFile ? bakPath : null,
        skippedDuplicate: true,
        wrote: false,
        keysWritten: keyPath,
        content: {},
      };
    }
    if (options.dryRun) {
      return {
        targetPath,
        bakPath: null,
        skippedDuplicate: false,
        wrote: false,
        keysWritten: keyPath,
        content: {},
      };
    }
    try {
      await fs.copyFile(targetPath, bakPath);
    } catch (err) {
      throw new KMindError(`Failed to backup MCP config: ${bakPath}`, {
        category: 'CONFIG_ERROR',
        severity: 'high',
        retryable: true,
        suggestion: 'Ensure the directory is writable',
        cause: err,
      });
    }
    const next = replaceTomlSection(
      raw,
      sectionName,
      renderTomlSection(sectionName, options.serverEntry as Record<string, unknown>),
    );
    await fs.writeFile(targetPath, next, 'utf8');
    return {
      targetPath,
      bakPath,
      skippedDuplicate: false,
      wrote: true,
      keysWritten: keyPath,
      content: {},
    };
  }

  if (options.dryRun) {
    return {
      targetPath,
      bakPath: null,
      skippedDuplicate: false,
      wrote: false,
      keysWritten: keyPath,
      content: {},
    };
  }

  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  if (hadFile) {
    try {
      await fs.copyFile(targetPath, bakPath);
    } catch (err) {
      throw new KMindError(`Failed to backup MCP config: ${bakPath}`, {
        category: 'CONFIG_ERROR',
        severity: 'high',
        retryable: true,
        suggestion: 'Ensure the directory is writable',
        cause: err,
      });
    }
  }
  const section = renderTomlSection(sectionName, options.serverEntry);
  const next = raw.length === 0 ? section : `${raw.replace(/\s*$/, '')}\n\n${section}`;
  await fs.writeFile(targetPath, next, 'utf8');

  return {
    targetPath,
    bakPath: hadFile ? bakPath : null,
    skippedDuplicate: false,
    wrote: true,
    keysWritten: keyPath,
    content: {},
  };
}

async function removeTomlSection(
  targetPath: string,
  sectionName: string,
  options: { dryRun?: boolean } = {},
): Promise<boolean> {
  let raw: string;
  try {
    raw = await fs.readFile(targetPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
  const lines = raw.split('\n');
  const headerRe = new RegExp(`^${escapeRe(`[${sectionName}]`)}\\s*$`);
  const start = lines.findIndex((l) => headerRe.test(l));
  if (start === -1) return false;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\[/.test(lines[i]!)) {
      end = i;
      break;
    }
  }
  // Swallow one trailing blank line before the next section, if any.
  while (end > start + 1 && lines[end - 1]!.trim() === '') end -= 1;
  const kept = [...lines.slice(0, start), ...lines.slice(end)];
  const next = kept.join('\n').replace(/\n{3,}/g, '\n\n');
  if (options.dryRun) return false;
  await fs.writeFile(targetPath, next.endsWith('\n') ? next : `${next}\n`, 'utf8');
  return true;
}
