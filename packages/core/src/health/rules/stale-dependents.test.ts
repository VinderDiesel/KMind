import { describe, expect, it } from 'vitest';
import { createKnowledgeAsset, resetFactoryCounters } from '@kmind/shared';
import { checkStaleDependents } from './stale-dependents.js';

describe('checkStaleDependents', () => {
  it('given target superseded when checked then dependent gets one medium issue and target none', () => {
    resetFactoryCounters();
    const b = createKnowledgeAsset({
      id: 'k-2026-11-12-001',
      title: 'B 旧结论',
      project: 'p',
    });
    const a = createKnowledgeAsset({
      id: 'k-2026-11-12-002',
      title: 'A 引用方',
      project: 'p',
      related: [b.id],
    });
    const c = createKnowledgeAsset({
      id: 'k-2026-11-12-003',
      title: 'C 新结论',
      project: 'p',
      links: [{ id: b.id, relation: 'supersedes' }],
    });
    const deprecatedB = { ...b, status: 'deprecated' as const };
    const issues = checkStaleDependents(
      [deprecatedB, a, c],
      [
        { fromId: a.id, toId: b.id, relationType: 'related_to' },
        { fromId: c.id, toId: b.id, relationType: 'supersedes' },
      ],
      new Date('2026-11-12T00:00:00.000Z'),
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      rule: 'stale_dependents',
      severity: 'medium',
      assetId: a.id,
    });
    expect(issues[0]?.message).toContain(b.id);
    expect(issues[0]?.nextAction).toContain('kmind expiry');
    expect(issues.some((i) => i.assetId === b.id)).toBe(false);
    expect(issues.some((i) => i.assetId === c.id)).toBe(false);
  });

  it('given expired target when checked then dependent flagged', () => {
    resetFactoryCounters();
    const target = {
      ...createKnowledgeAsset({
        id: 'k-2026-11-12-004',
        title: '过期卡',
        project: 'p',
      }),
      expiresAt: '2020-01-01T00:00:00.000Z',
    };
    const dep = createKnowledgeAsset({
      id: 'k-2026-11-12-005',
      title: '引用方',
      project: 'p',
      links: [{ id: target.id, relation: 'derives_from' }],
    });
    const issues = checkStaleDependents(
      [target, dep],
      [{ fromId: dep.id, toId: target.id, relationType: 'derives_from' }],
      new Date('2026-11-12T00:00:00.000Z'),
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]?.message).toContain('expired');
  });

  it('given fresh target when checked then no issue', () => {
    resetFactoryCounters();
    const target = createKnowledgeAsset({
      id: 'k-2026-11-12-006',
      title: '新鲜卡',
      project: 'p',
    });
    const dep = createKnowledgeAsset({
      id: 'k-2026-11-12-007',
      title: '引用方',
      project: 'p',
      related: [target.id],
    });
    const issues = checkStaleDependents(
      [target, dep],
      [{ fromId: dep.id, toId: target.id, relationType: 'related_to' }],
      new Date('2026-11-12T00:00:00.000Z'),
    );
    expect(issues).toEqual([]);
  });
});
