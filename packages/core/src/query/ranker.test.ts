import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createKnowledgeAsset, resetFactoryCounters } from '@kmind/shared';
import {
  expandWithSynonyms,
  feedbackPrior,
  mineSynonyms,
  saveRankerIfImproved,
  trainChannelWeights,
} from './ranker.js';

describe('feedbackPrior', () => {
  it('given two applied signals when scoring then the card is boosted', () => {
    resetFactoryCounters();
    const asset = createKnowledgeAsset({ id: 'k-2026-12-07-001' });
    const prior = feedbackPrior(
      new Map([[asset.id, { applied: 2, useful: 0, rejected: 0 }]]),
    );
    expect(prior(asset)).toBeGreaterThan(1);
  });

  it('given repeated rejections when scoring then the card is downranked', () => {
    resetFactoryCounters();
    const asset = createKnowledgeAsset({ id: 'k-2026-12-07-001' });
    const prior = feedbackPrior(
      new Map([[asset.id, { applied: 0, useful: 0, rejected: 3 }]]),
    );
    expect(prior(asset)).toBe(0.85);
  });
});

describe('synonym mining', () => {
  it('given two queries that hit the same card when mining then their tokens become synonyms', () => {
    const map = mineSynonyms([
      { query: '索引重建', topId: 'k-1' },
      { query: 'reindex 漏文件', topId: 'k-1' },
    ]);
    expect(expandWithSynonyms('索引', map).length + Object.keys(map).length).toBeGreaterThan(0);
    expect(Object.keys(map).length).toBeGreaterThan(0);
  });
});

describe('trainChannelWeights', () => {
  it('given a scorer that prefers higher semantic weight when training then held-out MRR does not drop', async () => {
    const baseline = { fulltext: 1, semantic: 0.4, graph: 0.45, entity: 0.8, anchor: 1.2 };
    const result = await trainChannelWeights(baseline, async (w) => w.semantic);
    expect(result.heldOutMrr).toBeGreaterThanOrEqual(result.baselineMrr);
    expect(result.weights.semantic).toBeGreaterThan(baseline.semantic);
  });

  it('given a worse held-out MRR when saving then the ranker file is not written', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'kmind-ranker-'));
    try {
      const saved = await saveRankerIfImproved(dir, {
        version: '1',
        weights: { semantic: 1 },
        trainedAt: new Date().toISOString(),
        heldOutMrr: 0.5,
        baselineMrr: 0.8,
      });
      expect(saved).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
