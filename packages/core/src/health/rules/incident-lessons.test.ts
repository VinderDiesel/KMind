import { describe, expect, it } from 'vitest';
import type { KnowledgeAsset } from '@kmind/shared';
import type { DependencyRelationRow } from '../../lifecycle/dependents.js';
import { checkIncidentLessons } from './incident-lessons.js';

function asset(overrides: Partial<KnowledgeAsset>): KnowledgeAsset {
  const now = '2026-11-18T12:00:00.000Z';
  return {
    id: 'k-2026-11-18-001',
    type: 'incident',
    title: '预算裁剪故障',
    project: 'demo',
    timestamp: now,
    status: 'draft',
    confidence: 0.8,
    expiresAt: null,
    source: { terminal: 'manual', rawPath: 'raw/manual/x.md', capturedAt: now },
    context: {
      problem: 'p',
      alternatives: [],
      decision: 'd',
      rationale: 'r',
      tradeOffs: [],
    },
    tags: [],
    related: [],
    links: [],
    body: 'body',
    ontologyClass: 'Incident',
    metadata: {},
    ...overrides,
  } as KnowledgeAsset;
}

describe('checkIncidentLessons', () => {
  it('given incident without inbound derives_from when checked then one medium issue', () => {
    const issues = checkIncidentLessons([asset({})], []);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      rule: 'incident_without_lesson',
      severity: 'medium',
      assetId: 'k-2026-11-18-001',
    });
    expect(issues[0]!.message).toContain('尚未沉淀可复用经验');
    expect(issues[0]!.nextAction).toContain(
      'kmind capture --type pitfall --project demo --incident k-2026-11-18-001',
    );
  });

  it('given lesson derives_from incident when checked then no issue', () => {
    const relations: DependencyRelationRow[] = [
      {
        fromId: 'k-2026-11-18-002',
        toId: 'k-2026-11-18-001',
        relationType: 'derives_from',
      },
    ];
    expect(checkIncidentLessons([asset({})], relations)).toEqual([]);
  });

  it('given deprecated incident when checked then no issue', () => {
    const issues = checkIncidentLessons(
      [asset({ id: 'k-2026-11-18-003', status: 'deprecated' })],
      [],
    );
    expect(issues).toEqual([]);
  });

  it('given no incidents when checked then zero output', () => {
    const issues = checkIncidentLessons(
      [asset({ type: 'pitfall', ontologyClass: 'Pitfall' })],
      [],
    );
    expect(issues).toEqual([]);
  });
});
