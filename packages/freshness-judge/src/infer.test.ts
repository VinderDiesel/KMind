import { describe, expect, it } from 'vitest';
import { buildPairFeatures } from './features.js';
import { createJudge } from './infer.js';
import { WeightsSchema } from './schema.js';

const sameProjectSupersedes = WeightsSchema.parse({
  version: 1,
  inputDim: 9,
  hiddenDim: 1,
  labels: ['unrelated', 'duplicate', 'supersedes'],
  w1: [0, 0, 0, 0, 0, 10, 0, 0, 0],
  b1: [0],
  w2: [0, 0, 1],
  b2: [0, 0, 0],
});

describe('freshness judge forward', () => {
  it('given same project pair when scored with fixture weights then supersedes', () => {
    const judge = createJudge(sameProjectSupersedes);
    const features = buildPairFeatures({
      newTitle: 'frontend stack vue',
      newBody: 'use vue for the web app',
      newProject: 'demo',
      newType: 'best_practice',
      newTimestamp: '2026-12-02T00:00:00.000Z',
      candidateTitle: 'frontend stack react',
      candidateBody: 'use react for the web app',
      candidateProject: 'demo',
      candidateType: 'best_practice',
      candidateTimestamp: '2026-01-01T00:00:00.000Z',
    });
    expect(features[5]).toBe(1);
    const pred = judge.score({
      newTitle: 'frontend stack vue',
      newBody: 'use vue for the web app',
      newProject: 'demo',
      newType: 'best_practice',
      newTimestamp: '2026-12-02T00:00:00.000Z',
      candidateTitle: 'frontend stack react',
      candidateBody: 'use react for the web app',
      candidateProject: 'demo',
      candidateType: 'best_practice',
      candidateTimestamp: '2026-01-01T00:00:00.000Z',
    });
    expect(pred.label).toBe('supersedes');
    expect(pred.confidence).toBeGreaterThan(0.75);
  });

  it('given different project when scored then confidence stays below the gate', () => {
    const judge = createJudge(sameProjectSupersedes);
    const pred = judge.score({
      newTitle: 'frontend stack vue',
      newBody: 'use vue',
      newProject: 'other',
      candidateTitle: 'frontend stack react',
      candidateBody: 'use react',
      candidateProject: 'demo',
      candidateType: 'best_practice',
      candidateTimestamp: '2026-01-01T00:00:00.000Z',
    });
    expect(pred.confidence).toBeLessThan(0.75);
  });
});
