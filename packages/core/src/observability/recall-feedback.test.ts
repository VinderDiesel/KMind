import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { appendRecallFeedback } from './recall-feedback.js';
import { RecallFeedbackEntrySchema } from '@kmind/shared';

const tmpDirs: string[] = [];

afterEach(async () => {
  for (const dir of tmpDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('appendRecallFeedback', () => {
  it('given useful feedback when append then jsonl line exists', async () => {
    const auditDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-fb-'));
    tmpDirs.push(auditDir);
    const file = await appendRecallFeedback(auditDir, {
      useful: true,
      focusId: 'k-2026-11-18-001-abcd',
      query: 'lock',
    });
    expect(file).toContain('recall-feedback');
    const body = await fs.readFile(file, 'utf8');
    expect(body).toContain('"useful":true');
  });

  it('given cause and project when append then persisted and schema-valid', async () => {
    const auditDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-fb-'));
    tmpDirs.push(auditDir);
    const file = await appendRecallFeedback(auditDir, {
      useful: false,
      focusId: 'k-2026-11-18-001-abcd',
      query: 'lock',
      cause: 'retrieval',
      project: 'demo',
    });
    const line = (await fs.readFile(file, 'utf8')).trim();
    const parsed = RecallFeedbackEntrySchema.parse(JSON.parse(line));
    expect(parsed.cause).toBe('retrieval');
    expect(parsed.project).toBe('demo');
  });

  it('given invalid cause then append is rejected', async () => {
    const auditDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-fb-'));
    tmpDirs.push(auditDir);
    await expect(
      appendRecallFeedback(auditDir, {
        useful: false,
        cause: 'bogus' as never,
      }),
    ).rejects.toThrow();
  });

  it('parses legacy feedback line without cause/project', () => {
    const parsed = RecallFeedbackEntrySchema.parse({
      version: '1',
      useful: false,
      timestamp: '2026-11-01T00:00:00.000Z',
    });
    expect(parsed.cause).toBeUndefined();
    expect(parsed.project).toBeUndefined();
  });
});
