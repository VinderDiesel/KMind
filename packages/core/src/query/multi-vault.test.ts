import { describe, expect, it } from 'vitest';
import { fuseRrf, titleJaccard } from './multi-vault.js';
import type { SearchResult } from './types.js';
import type { KnowledgeAsset } from '@kmind/shared';

function hit(
  id: string,
  title: string,
  vault: 'project' | 'personal',
  score: number,
): SearchResult {
  return {
    asset: {
      id,
      title,
      type: 'best_practice',
      project: vault === 'personal' ? 'personal' : 'demo',
    } as KnowledgeAsset,
    score,
    matchedBy: ['fulltext'],
    vault,
    vaultRoot: vault === 'personal' ? '/p' : '/proj',
  };
}

describe('multi-vault fuseRrf', () => {
  it('ranks by RRF with personal weight', () => {
    const { results } = fuseRrf(
      [hit('k-1', 'Alpha Feature', 'project', 1)],
      [hit('k-2', 'Beta Pattern', 'personal', 1)],
      { limit: 10, personalWeight: 0.85, rrfK: 60, personalMaxRatio: 0.5 },
    );
    expect(results[0]?.asset.id).toBe('k-1');
    expect(results.map((r) => r.asset.id)).toContain('k-2');
  });

  it('caps personal hits by personalMaxRatio', () => {
    const personal = Array.from({ length: 8 }, (_, i) =>
      hit(`k-p-${i}`, `Personal ${i} unique topic`, 'personal', 1 - i * 0.01),
    );
    const project = [
      hit('k-proj', 'Project Only Card Unique', 'project', 1),
    ];
    const { results } = fuseRrf(project, personal, {
      limit: 4,
      personalWeight: 1,
      rrfK: 60,
      personalMaxRatio: 0.5,
    });
    const personalCount = results.filter((r) => r.vault === 'personal').length;
    expect(personalCount).toBeLessThanOrEqual(2);
    expect(results.some((r) => r.vault === 'project')).toBe(true);
  });

  it('dedupes cross-vault near-duplicate titles preferring project', () => {
    const { results, hints } = fuseRrf(
      [hit('k-proj', '多请求并行化消除串行', 'project', 1)],
      [hit('k-pers', '多请求并行化消除串行', 'personal', 1)],
      { limit: 10, personalWeight: 1, rrfK: 60, personalMaxRatio: 1 },
    );
    expect(results).toHaveLength(1);
    expect(results[0]?.vault).toBe('project');
    expect(hints.some((h) => h.includes('cross_vault_dedupe'))).toBe(true);
  });

  it('titleJaccard is high for near duplicates', () => {
    expect(
      titleJaccard('多请求并行化消除串行', '多请求并行化消除串行'),
    ).toBeGreaterThanOrEqual(0.9);
  });

  it('lets high hybrid score lift personal above weak project hit', () => {
    const { results } = fuseRrf(
      [hit('k-proj', 'unrelated project note', 'project', 0.05)],
      [hit('k-pers', '多请求并行化场景命中', 'personal', 2.0)],
      { limit: 5, personalWeight: 0.85, rrfK: 60, personalMaxRatio: 1 },
    );
    expect(results[0]?.asset.id).toBe('k-pers');
  });
});
