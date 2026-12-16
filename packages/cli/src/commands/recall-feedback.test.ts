import { afterEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { KMindError, RecallFeedbackEntrySchema } from '@kmind/shared';
import { cmdRecallFeedback } from './recall-feedback.js';
import type { AppContext } from '../context.js';

const tmpDirs: string[] = [];

afterEach(async () => {
  for (const dir of tmpDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

async function runFeedback(options: {
  useful: boolean;
  cause?: string;
  project?: string;
  focusId?: string;
}) {
  const auditDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-cli-fb-'));
  tmpDirs.push(auditDir);
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  try {
    await cmdRecallFeedback(
      { vault: { auditDir }, json: true } as unknown as AppContext,
      options,
    );
    return JSON.parse(spy.mock.calls.map((c) => String(c[0])).join('')) as {
      ok: boolean;
      path: string;
      cause?: string;
      project?: string;
    };
  } finally {
    spy.mockRestore();
  }
}

describe('cmdRecallFeedback cause/project', () => {
  it('persists cause and project to jsonl', async () => {
    const out = await runFeedback({
      useful: false,
      cause: 'missing_content',
      project: 'demo',
      focusId: 'k-2026-11-18-001-abcd',
    });
    expect(out.cause).toBe('missing_content');
    expect(out.project).toBe('demo');
    const line = (await fs.readFile(out.path, 'utf8')).trim();
    const parsed = RecallFeedbackEntrySchema.parse(JSON.parse(line));
    expect(parsed.cause).toBe('missing_content');
    expect(parsed.project).toBe('demo');
  });

  it('rejects invalid cause with legal enum suggestion', async () => {
    await expect(
      runFeedback({ useful: false, cause: 'bogus' }),
    ).rejects.toMatchObject({
      category: 'CONFIG_ERROR',
      suggestion: expect.stringContaining('missing_content'),
    } satisfies Partial<KMindError>);
  });
});
