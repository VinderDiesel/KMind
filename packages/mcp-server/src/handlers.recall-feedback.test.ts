import { afterEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RecallFeedbackEntrySchema } from '@kmind/shared';
import { handleToolCall, type HandlerContext } from './handlers.js';

const tmpDirs: string[] = [];

afterEach(async () => {
  for (const dir of tmpDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

async function ctxWithAudit(): Promise<HandlerContext> {
  const auditDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-mcp-fb-'));
  tmpDirs.push(auditDir);
  return {
    vault: { auditDir, root: auditDir },
    engine: {},
    store: {},
    autoApprove: ['*'],
  } as unknown as HandlerContext;
}

describe('kmind_recall_feedback cause/project', () => {
  it('persists cause and project', async () => {
    const ctx = await ctxWithAudit();
    const res = await handleToolCall(
      'kmind_recall_feedback',
      { useful: false, cause: 'wrong_mapping', project: 'demo' },
      ctx,
    );
    const body = JSON.parse(res.content[0]!.text) as {
      ok: boolean;
      path: string;
      cause?: string;
      project?: string;
    };
    expect(body.ok).toBe(true);
    expect(body.cause).toBe('wrong_mapping');
    const line = (await fs.readFile(body.path, 'utf8')).trim();
    const parsed = RecallFeedbackEntrySchema.parse(JSON.parse(line));
    expect(parsed.cause).toBe('wrong_mapping');
    expect(parsed.project).toBe('demo');
  });

  it('rejects invalid cause with invalid_args', async () => {
    const ctx = await ctxWithAudit();
    const res = await handleToolCall(
      'kmind_recall_feedback',
      { useful: false, cause: 'bogus' },
      ctx,
    );
    const body = JSON.parse(res.content[0]!.text) as {
      error: string;
      suggestion: string;
    };
    expect(body.error).toBe('invalid_args');
    expect(body.suggestion).toContain('missing_content');
  });
});
