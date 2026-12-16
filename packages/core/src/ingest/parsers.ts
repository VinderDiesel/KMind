import {
  SessionRecordSchema,
  type DshSessionTrace,
  type DshToolCallTrace,
  type SessionMessage,
  type SessionRecord,
} from '@kmind/shared';

export interface ParseSessionOptions {
  sessionId: string;
  /** Platform id, recorded in metadata.platform. */
  platform?: string;
  /** Extra metadata merged into the record. */
  metadata?: Record<string, unknown>;
  /** Optional project override (projectFrom resolution happens upstream). */
  project?: string;
}

interface PlainLine {
  role?: unknown;
  content?: unknown;
  text?: unknown;
  timestamp?: unknown;
  toolName?: unknown;
  toolInput?: unknown;
  toolOutput?: unknown;
}

function parseLine(line: string): PlainLine | null {
  if (!line.trim()) return null;
  try {
    return JSON.parse(line) as PlainLine;
  } catch {
    return null;
  }
}

function toMessage(obj: PlainLine, fallbackRole: SessionMessage['role']): SessionMessage {
  const role = ['user', 'assistant', 'tool'].includes(
    String(obj.role ?? ''),
  )
    ? (String(obj.role) as SessionMessage['role'])
    : fallbackRole;
  return {
    role,
    content: String(obj.content ?? obj.text ?? ''),
    timestamp: String(obj.timestamp ?? new Date().toISOString()),
    toolName:
      typeof obj.toolName === 'string' ? obj.toolName : undefined,
    toolInput: obj.toolInput,
    toolOutput: obj.toolOutput,
  };
}

function finish(
  sessionId: string,
  messages: SessionMessage[],
  options: ParseSessionOptions,
  terminal: SessionRecord['terminal'],
  trace?: DshSessionTrace,
): SessionRecord {
  const startedAt =
    messages[0]?.timestamp && !Number.isNaN(Date.parse(messages[0].timestamp))
      ? messages[0].timestamp
      : new Date().toISOString();
  const endedAt = messages.at(-1)?.timestamp;
  return SessionRecordSchema.parse({
    terminal,
    sessionId,
    startedAt,
    endedAt,
    project: options.project,
    messages,
    ...(trace ? { trace } : {}),
    metadata: {
      path: options.metadata?.path,
      ...options.metadata,
      ...(options.platform ? { platform: options.platform } : {}),
    },
  });
}

/**
 * Generic JSONL parser: each line is `{ role?, content?, text?, timestamp?, ... }`.
 * Roles unknown default to assistant; used for Hermes / plain transcripts.
 */
export function parsePlainJsonl(
  raw: string,
  options: ParseSessionOptions,
): SessionRecord {
  const messages: SessionMessage[] = [];
  for (const line of raw.split('\n')) {
    const obj = parseLine(line);
    if (!obj) continue;
    messages.push(toMessage(obj, 'assistant'));
  }
  return finish(options.sessionId, messages, options, 'manual');
}

/**
 * Agent Client Protocol (ACP) JSONL: lines are `{ type, message: { role,
 * content }, timestamp }`. Content may be a string or an array of
 * `{ type: 'text', text }` parts; tolerate missing/bad timestamps.
 */
export function parseAcpJsonl(
  raw: string,
  options: ParseSessionOptions,
): SessionRecord {
  const messages: SessionMessage[] = [];
  for (const line of raw.split('\n')) {
    const obj = parseLine(line);
    if (!obj) continue;
    const message = (obj as unknown as { message?: unknown }).message as
      | PlainLine
      | undefined;
    if (!message) continue;
    const role = ['user', 'assistant', 'tool'].includes(
      String(message.role ?? ''),
    )
      ? (String(message.role) as SessionMessage['role'])
      : 'assistant';
    const content = extractContent(message.content);
    const timestamp =
      typeof message.timestamp === 'string' &&
      !Number.isNaN(Date.parse(message.timestamp))
        ? message.timestamp
        : new Date().toISOString();
    messages.push({ role, content, timestamp });
  }
  return finish(options.sessionId, messages, options, 'manual');
}

function extractContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (
        part &&
        typeof part === 'object' &&
        'text' in (part as Record<string, unknown>)
      ) {
        parts.push(String((part as Record<string, unknown>).text ?? ''));
      }
    }
    return parts.join('\n');
  }
  if (content && typeof content === 'object' && 'text' in content) {
    return String((content as Record<string, unknown>).text ?? '');
  }
  return '';
}

/**
 * Claude Code JSONL: lines are `{ type: user|assistant, message: { content },
 * timestamp }` (mirrors the claude-code adapter line semantics, self-contained
 * in core — no adapter package import).
 */
export function parseClaudeJsonl(
  raw: string,
  options: ParseSessionOptions,
): SessionRecord {
  const messages: SessionMessage[] = [];
  for (const line of raw.split('\n')) {
    const obj = parseLine(line);
    if (!obj) continue;
    const type = String(
      (obj as unknown as { type?: unknown }).type ?? '',
    );
    const role: SessionMessage['role'] =
      type === 'user' ? 'user' : type === 'tool' ? 'tool' : 'assistant';
    const message = (obj as unknown as { message?: unknown }).message as
      | PlainLine
      | undefined;
    const content = extractContent(message?.content ?? '');
    const timestamp =
      typeof obj.timestamp === 'string' ? obj.timestamp : new Date().toISOString();
    messages.push({
      role,
      content,
      timestamp,
      ...(message?.toolName ? { toolName: String(message.toolName) } : {}),
    });
  }
  return finish(options.sessionId, messages, options, 'manual');
}

/**
 * Codex JSONL: lines are `{ role, content|text, timestamp }` (mirrors the
 * codex adapter line semantics, self-contained in core).
 */
export function parseCodexJsonl(
  raw: string,
  options: ParseSessionOptions,
): SessionRecord {
  const messages: SessionMessage[] = [];
  for (const line of raw.split('\n').filter(Boolean)) {
    const obj = parseLine(line);
    if (!obj) continue;
    messages.push(toMessage(obj, 'assistant'));
  }
  return finish(options.sessionId, messages, options, 'manual');
}

/**
 * Extract `text` parts from a content array, dropping `reasoning` parts
 * (thinking traces are not knowledge-bearing).
 */
function extractTextParts(content: unknown): string {
  if (!Array.isArray(content)) return extractContent(content);
  const parts: string[] = [];
  for (const part of content) {
    if (!part || typeof part !== 'object') continue;
    const p = part as Record<string, unknown>;
    if (p.type !== 'text') continue;
    const text = String(p.text ?? '').trim();
    if (text) parts.push(text);
  }
  return parts.join('\n');
}

function epochToIso(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString();
  }
  if (typeof value === 'string' && !Number.isNaN(Date.parse(value))) {
    return new Date(value).toISOString();
  }
  return new Date().toISOString();
}

/** Valid event time as epoch ms, or null when absent/unparseable. */
function epochMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && !Number.isNaN(Date.parse(value))) {
    return Date.parse(value);
  }
  return null;
}

function utf8Bytes(value: unknown): number {
  if (typeof value === 'string') return Buffer.byteLength(value, 'utf8');
  if (value === undefined || value === null) return 0;
  try {
    return Buffer.byteLength(JSON.stringify(value), 'utf8');
  } catch {
    return 0;
  }
}

/**
 * UTF-8 byte size of all `text` parts in a DSH content array (or a plain
 * string). Unlike `extractTextParts` this does not trim, so it measures the
 * actual payload volume.
 */
function contentTextBytes(content: unknown): number {
  if (typeof content === 'string') return Buffer.byteLength(content, 'utf8');
  if (!Array.isArray(content)) return 0;
  let bytes = 0;
  for (const part of content) {
    if (!part || typeof part !== 'object') continue;
    const p = part as Record<string, unknown>;
    if (p.type !== 'text') continue;
    bytes += Buffer.byteLength(String(p.text ?? ''), 'utf8');
  }
  return bytes;
}

/** Coerce an external numeric field to a non-negative integer (0 fallback). */
function nonnegInt(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.trunc(n);
}

/**
 * DeepSeek Harness v4 session log: one JSON event per line
 * (`{ type, seq, time, data }`). Only real user turns and assistant text
 * replies become messages; runtime-context / system-reminder injections
 * (`data.source.kind !== 'user'`), reasoning traces, and tool chatter are
 * dropped so `minMessages` measures actual conversation.
 *
 * Alongside the messages a structured `DshSessionTrace` is collected
 * (turn/step counts, tool/call↔tool/result pairs, injected-context volume,
 * kmind tool usage, model/contextWindow, event time span) and attached to
 * the record as the optional `trace` field.
 */
export function parseDshJsonl(
  raw: string,
  options: ParseSessionOptions,
): SessionRecord {
  const messages: SessionMessage[] = [];
  let title: string | undefined;
  let cwd: string | undefined;
  let headerId: string | undefined;

  // --- trace accumulators ---
  let turns = 0;
  let steps = 0;
  let injectedCount = 0;
  let injectedBytes = 0;
  let model: string | undefined;
  let contextWindow: number | undefined;
  let firstTimeMs: number | null = null;
  let lastTimeMs: number | null = null;
  const toolCalls: DshToolCallTrace[] = [];
  /** callId → its entry, so tool/result can backfill resultBytes in place. */
  const callsById = new Map<string, DshToolCallTrace>();

  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let evt: { type?: unknown; time?: unknown; data?: unknown } & Record<
      string,
      unknown
    >;
    try {
      evt = JSON.parse(line) as typeof evt;
    } catch {
      continue;
    }
    const type = String(evt.type ?? '');
    const data = (evt.data ?? {}) as Record<string, unknown>;

    const timeMs = epochMs(evt.time);
    if (timeMs !== null) {
      if (firstTimeMs === null) firstTimeMs = timeMs;
      lastTimeMs = timeMs;
    }

    if (type === 'session') {
      if (typeof evt.id === 'string') headerId = evt.id;
      if (typeof evt.cwd === 'string') cwd = evt.cwd;
      continue;
    }
    if (type === 'session/title') {
      const t = data.title;
      if (typeof t === 'string' && t.trim()) title = t.trim();
      continue;
    }
    if (type === 'turn/end') {
      turns += 1;
      continue;
    }
    if (type === 'step/end') {
      steps += 1;
      continue;
    }
    if (type === 'request/context') {
      if (typeof data.model === 'string' && data.model) model = data.model;
      if (typeof data.contextWindow === 'number' && Number.isFinite(data.contextWindow)) {
        contextWindow = data.contextWindow;
      }
      continue;
    }
    if (type === 'tool/call') {
      const entry: DshToolCallTrace = {
        name: String(data.name ?? ''),
        turn: nonnegInt(data.turn),
        step: nonnegInt(data.step),
        argsBytes: utf8Bytes(data.arguments),
        resultBytes: 0,
        t: epochToIso(evt.time),
      };
      toolCalls.push(entry);
      if (typeof data.callId === 'string') callsById.set(data.callId, entry);
      continue;
    }
    if (type === 'tool/result') {
      const entry =
        typeof data.callId === 'string' ? callsById.get(data.callId) : undefined;
      if (entry) {
        const message = data.message as { content?: unknown } | undefined;
        entry.resultBytes = contentTextBytes(message?.content);
      }
      continue;
    }
    if (type === 'user/message') {
      const source = data.source as { kind?: unknown } | undefined;
      // Injected context blocks (runtime-context / system-reminder): counted
      // in the trace but dropped from the conversation.
      if (source && source.kind !== 'user') {
        injectedCount += 1;
        injectedBytes += contentTextBytes(data.content);
        continue;
      }
      const content = extractTextParts(data.content);
      if (!content) continue;
      messages.push({ role: 'user', content, timestamp: epochToIso(evt.time) });
      continue;
    }
    if (type === 'assistant/message') {
      const message = data.message as { content?: unknown } | undefined;
      const content = extractTextParts(message?.content);
      if (!content) continue;
      messages.push({
        role: 'assistant',
        content,
        timestamp: epochToIso(evt.time),
      });
    }
  }

  const nowIso = new Date().toISOString();
  const trace: DshSessionTrace = {
    turns,
    steps,
    toolCalls,
    injectedCount,
    injectedBytes,
    kmindCalls: toolCalls.filter((c) => c.name.toLowerCase().includes('kmind')),
    ...(model ? { model } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    startedAt:
      firstTimeMs !== null ? new Date(firstTimeMs).toISOString() : nowIso,
    endedAt: lastTimeMs !== null ? new Date(lastTimeMs).toISOString() : nowIso,
  };

  return finish(
    options.sessionId,
    messages,
    {
      ...options,
      metadata: {
        ...options.metadata,
        ...(title ? { title } : {}),
        ...(cwd ? { cwd } : {}),
        ...(headerId ? { dshSessionId: headerId } : {}),
      },
    },
    'manual',
    trace,
  );
}

/**
 * Cursor chats whole-file JSON: `{ messages: [{ role, content|text, timestamp,
 * toolName?, toolInput?, toolOutput? }] }` (ported from the cursor adapter
 * parseSession; unparseable files land as a single truncated user message).
 */
export function parseCursorChatsJson(
  raw: string,
  options: ParseSessionOptions,
): SessionRecord {
  const messages: SessionMessage[] = [];
  try {
    const data = JSON.parse(raw) as { messages?: unknown };
    if (Array.isArray(data.messages)) {
      for (const m of data.messages) {
        if (!m || typeof m !== 'object') continue;
        messages.push(toMessage(m as PlainLine, 'assistant'));
      }
    }
  } catch {
    messages.push({
      role: 'user',
      content: raw.slice(0, 2000),
      timestamp: new Date().toISOString(),
    });
  }
  return finish(options.sessionId, messages, options, 'manual');
}

/**
 * Dispatch by session format name (from descriptor `format`).
 * Falls back to plain-jsonl for unknown formats (schemas allow free strings).
 */
export function parseSessionByFormat(
  format: string,
  raw: string,
  options: ParseSessionOptions,
): SessionRecord {
  switch (format) {
    case 'acp-jsonl':
      return parseAcpJsonl(raw, options);
    case 'claude-jsonl':
      return parseClaudeJsonl(raw, options);
    case 'codex-jsonl':
      return parseCodexJsonl(raw, options);
    case 'dsh-jsonl':
      return parseDshJsonl(raw, options);
    case 'cursor-chats-json':
      return parseCursorChatsJson(raw, options);
    case 'plain-jsonl':
    default:
      return parsePlainJsonl(raw, options);
  }
}