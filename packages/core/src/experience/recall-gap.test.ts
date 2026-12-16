import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createVault } from '../storage/vault.js';
import { appendRecallFeedback } from '../observability/recall-feedback.js';
import { listExperienceCandidates } from './candidates.js';
import {
  RECALL_GAP_THRESHOLD,
  maybeStageMissingContentCandidate,
} from './recall-gap.js';

const tmpDirs: string[] = [];

describe('maybeStageMissingContentCandidate (P2-8)', () => {
  let dir: string;
  let vault: ReturnType<typeof createVault>;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-recallgap-'));
    tmpDirs.push(dir);
    vault = createVault(path.join(dir, 'vault'));
    await vault.init();
    await fs.mkdir(vault.auditDir, { recursive: true });
  });

  afterEach(async () => {
    for (const d of tmpDirs.splice(0)) {
      await fs.rm(d, { recursive: true, force: true });
    }
  });

  async function feed(n: number, cause: 'missing_content' | 'retrieval') {
    for (let i = 0; i < n; i++) {
      await appendRecallFeedback(vault.auditDir, {
        useful: false,
        query: `缺口场景 ${i}`,
        cause,
        project: 'demo',
        source: 'cli',
      });
    }
  }

  it('given below threshold when stage then no candidate', async () => {
    await feed(RECALL_GAP_THRESHOLD - 1, 'missing_content');
    const result = await maybeStageMissingContentCandidate(vault, 'demo');
    expect(result.created).toBeNull();
    expect(result.skippedReason).toBe('below_threshold');
    expect(await listExperienceCandidates(vault)).toHaveLength(0);
  });

  it('given threshold reached when stage then one open problem draft with queries', async () => {
    await feed(RECALL_GAP_THRESHOLD, 'missing_content');
    const result = await maybeStageMissingContentCandidate(vault, 'demo');
    expect(result.created).not.toBeNull();
    const candidates = await listExperienceCandidates(vault);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]!.status).toBe('open');
    expect(candidates[0]!.type).toBe('problem');
    expect(candidates[0]!.content).toContain('缺口场景 0');
    expect(candidates[0]!.content).toContain('## 适用场景');
    expect(candidates[0]!.sourceRef).toMatch(/^recall-gap:demo:\d{4}-W\d{2}$/);
  });

  it('given already staged this week when stage again then skipped', async () => {
    await feed(RECALL_GAP_THRESHOLD + 2, 'missing_content');
    const first = await maybeStageMissingContentCandidate(vault, 'demo');
    expect(first.created).not.toBeNull();
    const second = await maybeStageMissingContentCandidate(vault, 'demo');
    expect(second.created).toBeNull();
    expect(second.skippedReason).toBe('already_staged');
    expect(await listExperienceCandidates(vault)).toHaveLength(1);
  });

  it('given other cause or project when stage then untouched', async () => {
    await feed(5, 'retrieval');
    const result = await maybeStageMissingContentCandidate(vault, 'demo');
    expect(result.created).toBeNull();
    expect(result.missingCount).toBe(0);
  });
});
