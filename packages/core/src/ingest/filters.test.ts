import { describe, expect, it } from 'vitest';
import type { SessionRecord } from '@kmind/shared';
import { evaluateSessionFilters } from './filters.js';

function record(messages: Array<{ role: 'user' | 'assistant' | 'tool'; content: string }>): SessionRecord {
  return {
    terminal: 'manual',
    sessionId: 's1',
    startedAt: '2026-12-14T02:00:00.000Z',
    messages: messages.map((m) => ({ ...m, timestamp: '2026-12-14T02:00:01.000Z' })),
    metadata: {},
  };
}

describe('evaluateSessionFilters', () => {
  it('given too few messages when evaluate then skipped with reason', () => {
    const r = record([{ role: 'user', content: 'hi' }]);
    const out = evaluateSessionFilters(r, { minMessages: 4 });
    expect(out.skip).toBe(true);
    expect(out.reason).toMatch(/minMessages/i);
  });

  it('given enough user messages when evaluate then passes', () => {
    const r = record([
      { role: 'user', content: 'a' },
      { role: 'assistant', content: 'b' },
      { role: 'user', content: 'c' },
      { role: 'assistant', content: 'd' },
      { role: 'tool', content: 'e' },
    ]);
    const out = evaluateSessionFilters(r, { minMessages: 4 });
    expect(out.skip).toBe(false);
  });

  it('given no user messages when evaluate then skipped as pure command output', () => {
    const r = record([
      { role: 'assistant', content: 'ls' },
      { role: 'assistant', content: 'file1 file2' },
    ]);
    const out = evaluateSessionFilters(r, { minMessages: 1 });
    expect(out.skip).toBe(true);
    expect(out.reason).toMatch(/no user/i);
  });

  it('given too many redactions when evaluate then skipped as secret-heavy', () => {
    const r = record([
      { role: 'user', content: 'sk-abcdefghijklmnop123456 x1' },
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: 'AKIAIOSFODNN7EXAMPLE x2' },
      { role: 'assistant', content: 'done' },
      { role: 'user', content: 'ghp_abcdefghijklmnopqrstuvwxyz1234567890 x3' },
    ]);
    const out = evaluateSessionFilters(r, {
      minMessages: 1,
      maxRedactionHits: 3,
    });
    expect(out.skip).toBe(true);
    expect(out.reason).toMatch(/redaction/i);
  });

  it('given redactions under threshold when evaluate then passes', () => {
    const r = record([
      { role: 'user', content: 'sk-abcdefghijklmnop123 one' },
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: 'nothing else' },
      { role: 'assistant', content: 'done' },
    ]);
    const out = evaluateSessionFilters(r, {
      minMessages: 1,
      maxRedactionHits: 3,
    });
    expect(out.skip).toBe(false);
  });
});
