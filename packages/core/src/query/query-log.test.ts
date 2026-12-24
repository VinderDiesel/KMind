import { describe, expect, it } from 'vitest';
import { createKnowledgeAsset } from '@kmind/shared';
import { assemblyFromPack, hitsFromPack, hitsFromSearchResults } from './query-log.js';
import type { ContextPack } from '@kmind/shared';

describe('query log projection', () => {
  it('given search hits when projected then keeps matchedBy and vault', () => {
    const asset = createKnowledgeAsset({
      id: 'k-2026-01-01-001',
      title: 'advisory lock',
      type: 'pitfall',
    });
    const hits = hitsFromSearchResults([
      {
        asset,
        score: 0.7,
        matchedBy: ['fulltext', 'semantic'],
        vault: 'project',
      },
    ]);
    expect(hits[0]?.matchedBy).toEqual(['fulltext', 'semantic']);
    expect(hits[0]?.role).toBe('result');
    expect(hits[0]?.vault).toBe('project');
  });

  it('given pack payload when projected then records focus assembly', () => {
    const pack = {
      version: '1',
      detail: 'brief',
      intent: 'troubleshoot',
      focus: {
        id: 'k-2026-01-01-001',
        title: 'focus',
        type: 'pitfall',
        project: 'kmind',
        bodyExcerpt: '',
        tags: [],
        links: [],
        related: [],
      },
      alternatives: [
        {
          id: 'k-2026-01-01-002',
          title: 'alt',
          type: 'best_practice',
          score: 0.4,
          matchedBy: ['graph'],
        },
      ],
      related: [
        {
          id: 'k-2026-01-01-003',
          title: 'rel',
          type: 'concept',
          project: 'kmind',
          bodyExcerpt: '',
          tags: [],
          links: [],
          related: [],
        },
      ],
      facets: [{ type: 'pitfall', items: [] }],
      neighborhood: { depth: 1, truncated: false, nodes: [{ id: 'n' } as never], links: [] },
      codeAnchors: [],
      anchorImpact: [],
      problemStatus: null,
      hints: ['intent:troubleshoot'],
      trace: {
        mode: 'query',
        focusMatchedBy: ['fulltext'],
        channels: { fulltext: 2 },
      },
      budget: {
        maxChars: 4000,
        usedChars: 1200,
        truncated: false,
        truncatedSections: [],
        stopReason: 'within_budget',
      },
    } as ContextPack;

    const hits = hitsFromPack(pack);
    expect(hits[0]?.role).toBe('focus');
    expect(hits[0]?.matchedBy).toEqual(['fulltext']);
    expect(hits[1]?.role).toBe('alternative');
    expect(hits[2]?.role).toBe('related');
    expect(hits[2]?.id).toBe('k-2026-01-01-003');
    const assembly = assemblyFromPack(pack);
    expect(assembly.mode).toBe('query');
    expect(assembly.relatedIds).toEqual(['k-2026-01-01-003']);
    expect(assembly.facetTypes).toEqual(['pitfall']);
    expect(assembly.budget?.usedChars).toBe(1200);
  });
});
