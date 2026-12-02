import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadFreshnessJudge, resolveFreshnessModelDir } from './load.js';

describe('loadFreshnessJudge', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    dirs.length = 0;
  });

  it('given missing weights when load then returns null', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'kmind-judge-'));
    dirs.push(dir);
    expect(loadFreshnessJudge(dir)).toBeNull();
  });

  it('given invalid json when load then returns null', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'kmind-judge-'));
    dirs.push(dir);
    writeFileSync(path.join(dir, 'weights.json'), '{', 'utf8');
    expect(loadFreshnessJudge(dir)).toBeNull();
  });

  it('given valid weights when load then scores a pair', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'kmind-judge-'));
    dirs.push(dir);
    writeFileSync(
      path.join(dir, 'weights.json'),
      JSON.stringify({
        version: 1,
        inputDim: 9,
        hiddenDim: 1,
        labels: ['unrelated', 'duplicate', 'supersedes'],
        w1: [0, 0, 0, 0, 0, 10, 0, 0, 0],
        b1: [0],
        w2: [0, 0, 1],
        b2: [0, 0, 0],
      }),
      'utf8',
    );
    const judge = loadFreshnessJudge(dir);
    expect(judge).not.toBeNull();
    const pred = judge!.score({
      newTitle: 'a',
      newBody: 'b',
      newProject: 'p',
      candidateTitle: 'c',
      candidateBody: 'd',
      candidateProject: 'p',
      candidateType: 'pitfall',
      candidateTimestamp: '2026-01-01T00:00:00.000Z',
    });
    expect(pred.label).toBe('supersedes');
  });

  it('given no artifact when resolve from temp then returns null', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'kmind-judge-walk-'));
    dirs.push(dir);
    expect(resolveFreshnessModelDir(dir)).toBeNull();
  });
});
