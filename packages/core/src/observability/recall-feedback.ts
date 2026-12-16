import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  RECALL_FEEDBACK_DIRNAME,
  RECALL_FEEDBACK_VERSION,
  RecallFeedbackEntrySchema,
  type RecallFeedbackEntry,
} from '@kmind/shared';

/**
 * Append one local recall usefulness feedback line under audit/recall-feedback/.
 * Does not mutate knowledge Markdown.
 */
export async function appendRecallFeedback(
  auditDir: string,
  entry: Omit<RecallFeedbackEntry, 'timestamp' | 'version'> & {
    timestamp?: string;
  },
): Promise<string> {
  const full = RecallFeedbackEntrySchema.parse({
    version: RECALL_FEEDBACK_VERSION,
    useful: entry.useful,
    focusId: entry.focusId,
    query: entry.query,
    note: entry.note,
    source: entry.source,
    cause: entry.cause,
    project: entry.project,
    applied: entry.applied,
    changedFiles: entry.changedFiles,
    changedDecision: entry.changedDecision,
    timestamp: entry.timestamp ?? new Date().toISOString(),
  });
  const day = full.timestamp.slice(0, 10);
  const dir = path.join(auditDir, RECALL_FEEDBACK_DIRNAME);
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, `${day}.jsonl`);
  await fs.appendFile(file, `${JSON.stringify(full)}\n`, 'utf8');
  return file;
}

/**
 * Load recall feedback entries from audit/recall-feedback/*.jsonl within a
 * relative window. Corrupt lines / invalid entries are skipped (never throws).
 */
export async function loadRecentRecallFeedback(
  auditDir: string,
  options: { windowHours: number; now?: Date },
): Promise<RecallFeedbackEntry[]> {
  const now = options.now ?? new Date();
  const windowHours = Math.max(1, Math.floor(options.windowHours));
  const startMs = now.getTime() - windowHours * 60 * 60 * 1000;
  const endMs = now.getTime();
  const dir = path.join(auditDir, RECALL_FEEDBACK_DIRNAME);

  let files: string[];
  try {
    files = (await fs.readdir(dir))
      .filter((name) => name.endsWith('.jsonl'))
      .sort();
  } catch {
    return [];
  }

  const entries: RecallFeedbackEntry[] = [];
  for (const name of files) {
    let text: string;
    try {
      text = await fs.readFile(path.join(dir, name), 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(trimmed);
      } catch {
        continue;
      }
      const parsed = RecallFeedbackEntrySchema.safeParse(parsedJson);
      if (!parsed.success) continue;
      const entry = parsed.data;
      const ts = Date.parse(entry.timestamp);
      if (!Number.isFinite(ts)) continue;
      if (ts < startMs || ts > endMs) continue;
      entries.push(entry);
    }
  }
  return entries.sort((a, b) =>
    a.timestamp === b.timestamp
      ? 0
      : a.timestamp < b.timestamp
        ? -1
        : 1,
  );
}
