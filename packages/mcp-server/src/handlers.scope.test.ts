import { describe, expect, it, vi } from 'vitest';
import type { QueryEngine } from '@kmind/core';
import { handleToolCall, type HandlerContext } from './handlers.js';

function mockEngine(overrides: Partial<QueryEngine> = {}): QueryEngine {
  return {
    search: vi.fn(async () => [
      {
        asset: {
          id: 'k-2026-12-11-001-aaaa',
          title: 'from personal',
          type: 'best_practice',
          project: 'personal',
        },
        score: 1,
        matchedBy: ['fulltext'],
        vault: 'personal' as const,
        vaultRoot: '/personal',
      },
    ]),
    pack: vi.fn(async () => ({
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
    })),
    getById: vi.fn(async () => null),
    related: vi.fn(async () => []),
    graphQuery: vi.fn(async () => []),
    status: vi.fn(async () => ({})),
    problemStatus: vi.fn(async () => ({})),
    coverage: vi.fn(async () => ({})),
    ...overrides,
  } as unknown as QueryEngine;
}

describe('handlers scope', () => {
  it('kmind_search returns vault field and forwards scope=project', async () => {
    const engine = mockEngine();
    const ctx = {
      vault: { auditDir: '/tmp', root: '/proj/.kmind-knowledge' },
      engine,
      store: {},
      autoApprove: ['*'],
      projectVaultPath: '/proj/.kmind-knowledge',
      personalVaultPath: '/personal',
      personalVaultAvailable: true,
    } as unknown as HandlerContext;

    const res = await handleToolCall(
      'kmind_search',
      { query: '并行', scope: 'project' },
      ctx,
    );
    const body = JSON.parse(res.content[0]!.text) as Array<{ vault?: string }>;
    expect(engine.search).toHaveBeenCalledWith(
      expect.objectContaining({ scope: 'project' }),
    );
    expect(body[0]?.vault).toBe('personal');
  });

  it('kmind_search omits scope when unset so defaultScope applies', async () => {
    const engine = mockEngine();
    const ctx = {
      vault: { auditDir: '/tmp', root: '/proj/.kmind-knowledge' },
      engine,
      store: {},
      autoApprove: ['*'],
    } as unknown as HandlerContext;

    await handleToolCall('kmind_search', { query: '并行' }, ctx);
    const arg = (engine.search as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(arg.scope).toBeUndefined();
  });

  it('kmind_vaults reports dual vault availability', async () => {
    const ctx = {
      vault: { auditDir: '/tmp', root: '/proj/.kmind-knowledge' },
      engine: mockEngine(),
      store: {},
      autoApprove: ['*'],
      projectVaultPath: '/proj/.kmind-knowledge',
      personalVaultPath: '/home/.kmind',
      personalVaultAvailable: true,
    } as unknown as HandlerContext;

    const res = await handleToolCall('kmind_vaults', {}, ctx);
    const body = JSON.parse(res.content[0]!.text) as {
      personalVaultAvailable: boolean;
      projectVault: string;
    };
    expect(body.personalVaultAvailable).toBe(true);
    expect(body.projectVault).toBe('/proj/.kmind-knowledge');
  });

  it('kmind_pack forwards detail=brief and returns nextQueries with hint', async () => {
    const engine = mockEngine({
      pack: vi.fn(async () => ({
        version: '1',
        detail: 'brief',
        query: undefined,
        focus: {
          id: 'k-2026-12-11-001-aaaa',
          title: 'from personal',
          type: 'best_practice',
          project: 'personal',
          bodyExcerpt: '',
          summary: 'summary',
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
        hints: ['detail_brief_omitted_neighborhood'],
        nextQueries: ['kmind pack --id k-2026-12-11-001-aaaa --detail full'],
      })) as unknown as QueryEngine['pack'],
    });
    const ctx = {
      vault: { auditDir: '/tmp', root: '/proj/.kmind-knowledge' },
      engine,
      store: {},
      autoApprove: ['*'],
    } as unknown as HandlerContext;

    const res = await handleToolCall(
      'kmind_pack',
      { id: 'k-2026-12-11-001-aaaa', detail: 'brief' },
      ctx,
    );
    const body = JSON.parse(res.content[0]!.text) as {
      detail?: string;
      nextQueries?: string[];
      hints?: string[];
    };
    expect(engine.pack).toHaveBeenCalledWith(
      expect.objectContaining({ detail: 'brief' }),
    );
    expect(body.nextQueries?.[0]).toContain('--detail full');
    expect(body.hints).toContain('detail_brief_omitted_neighborhood');
  });

  it('kmind_pack given invalid detail falls back to standard with hint', async () => {
    const engine = mockEngine();
    const ctx = {
      vault: { auditDir: '/tmp', root: '/proj/.kmind-knowledge' },
      engine,
      store: {},
      autoApprove: ['*'],
    } as unknown as HandlerContext;

    const res = await handleToolCall(
      'kmind_pack',
      { query: 'q', detail: 'bogus' },
      ctx,
    );
    const args = (engine.pack as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(args.detail).toBeUndefined();
    const body = JSON.parse(res.content[0]!.text) as { hints: string[] };
    expect(body.hints.some((h) => h.includes('invalid detail=bogus'))).toBe(
      true,
    );
  });
});
