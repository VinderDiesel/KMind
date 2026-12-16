import { describe, expect, it, vi } from 'vitest';
import type { QueryEngine } from '@kmind/core';
import { handleToolCall, type HandlerContext } from './handlers.js';

function mockEngine(): QueryEngine {
  const pack = vi.fn(async (opts: { maxChars?: number } = {}) => ({
    version: '1',
    query: 'q',
    focus: {
      id: 'k-2026-12-11-001-aaaa',
      title: 'from personal',
      type: 'best_practice',
      project: 'personal',
      bodyExcerpt: 'x',
      tags: [],
      links: [],
      related: [],
      vault: 'personal',
    },
    alternatives: [],
    neighborhood: null,
    codeAnchors: [],
    anchorImpact: [],
    problemStatus: null,
    related: [],
    hints: [],
    budget: {
      maxChars: opts.maxChars ?? 12000,
      usedChars: 10,
      truncated: false,
      truncatedSections: [],
      stopReason: 'within_budget',
    },
  }));
  return {
    search: vi.fn(async () => []),
    pack,
    getById: vi.fn(async () => null),
    related: vi.fn(async () => []),
    graphQuery: vi.fn(async () => []),
    status: vi.fn(async () => ({})),
    problemStatus: vi.fn(async () => ({})),
    coverage: vi.fn(async () => ({})),
  } as unknown as QueryEngine;
}

function ctxFor(engine: QueryEngine): HandlerContext {
  return {
    vault: { auditDir: '/tmp', root: '/proj/.kmind-knowledge' },
    engine,
    store: {},
    autoApprove: ['*'],
  } as unknown as HandlerContext;
}

describe('kmind_pack session dedup (P1-5)', () => {
  function engineWithFingerprint(fp: string): QueryEngine {
    const pack = vi.fn(async () => ({
      version: '1',
      query: 'q',
      fingerprint: fp,
      focus: {
        id: 'k-2026-12-11-001-aaaa',
        title: 't',
        type: 'best_practice',
        project: 'p',
        bodyExcerpt: 'long body',
        tags: [],
        links: [],
        related: [],
      },
      alternatives: [],
      neighborhood: null,
      codeAnchors: [],
      anchorImpact: [],
      problemStatus: null,
      related: [],
      hints: [],
    }));
    return { pack } as unknown as QueryEngine;
  }

  it('given same fingerprint twice when pack then second is alreadyRecalled', async () => {
    const engine = engineWithFingerprint('fp-dedup-test-1');
    const first = await handleToolCall(
      'kmind_pack',
      { query: 'q' },
      ctxFor(engine),
    );
    const firstBody = JSON.parse(first.content[0]!.text) as {
      hints: string[];
      focus: { bodyExcerpt: string };
    };
    expect(firstBody.hints.some((h) => h.startsWith('alreadyRecalled'))).toBe(
      false,
    );
    expect(firstBody.focus.bodyExcerpt).toBe('long body');

    const second = await handleToolCall(
      'kmind_pack',
      { query: 'q' },
      ctxFor(engine),
    );
    const secondBody = JSON.parse(second.content[0]!.text) as {
      hints: string[];
      focus: { bodyExcerpt: string };
    };
    expect(
      secondBody.hints.some((h) => h === 'alreadyRecalled:fp-dedup-test-1'),
    ).toBe(true);
    expect(secondBody.focus.bodyExcerpt).toBe('');
  });
});

describe('kmind_pack maxChars', () => {
  it('forwards finite positive maxChars and echoes budget.maxChars', async () => {
    const engine = mockEngine();
    const res = await handleToolCall(
      'kmind_pack',
      { query: 'q', maxChars: 900 },
      ctxFor(engine),
    );
    const args = (engine.pack as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(args.maxChars).toBe(900);
    const body = JSON.parse(res.content[0]!.text) as {
      budget?: { maxChars: number };
      hints: string[];
    };
    expect(body.budget?.maxChars).toBe(900);
    expect(body.hints.some((h) => h.includes('invalid max_chars'))).toBe(false);
  });

  it('given invalid maxChars falls back to detail default with hint', async () => {
    const engine = mockEngine();
    const res = await handleToolCall(
      'kmind_pack',
      { query: 'q', maxChars: -5 },
      ctxFor(engine),
    );
    const args = (engine.pack as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(args.maxChars).toBeUndefined();
    const body = JSON.parse(res.content[0]!.text) as { hints: string[] };
    expect(
      body.hints.some((h) => h.includes('invalid max_chars=-5，已回落默认 12000')),
    ).toBe(true);
  });

  it('given invalid maxChars with detail=brief falls back to 4000', async () => {
    const engine = mockEngine();
    const res = await handleToolCall(
      'kmind_pack',
      { query: 'q', detail: 'brief', maxChars: 0 },
      ctxFor(engine),
    );
    const body = JSON.parse(res.content[0]!.text) as { hints: string[] };
    expect(
      body.hints.some((h) => h.includes('invalid max_chars=0，已回落默认 4000')),
    ).toBe(true);
  });
});
