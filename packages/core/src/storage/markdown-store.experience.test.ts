import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PERSONAL_EXPERIENCE_PROJECT } from '@kmind/shared';
import { MarkdownStore } from './markdown-store.js';
import type { KnowledgeAsset } from '@kmind/shared';

describe('MarkdownStore personal experience layout', () => {
  let dir: string;
  let store: MarkdownStore;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-md-'));
    store = new MarkdownStore(dir);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('given personal asset with language/industry when write then nests path', async () => {
    const asset = sampleAsset({
      id: 'k-2026-12-09-001',
      project: PERSONAL_EXPERIENCE_PROJECT,
      metadata: { language: 'typescript', industry: 'general' },
    });
    const filePath = await store.write(asset);
    expect(filePath).toBe(
      path.join(dir, 'typescript', 'general', 'k-2026-12-09-001.md'),
    );
    const listed = await store.list();
    expect(listed).toContain(filePath);
    const read = await store.read('k-2026-12-09-001');
    expect(read?.metadata.language).toBe('typescript');
  });

  it('given non-personal asset when write then stays flat', async () => {
    const asset = sampleAsset({
      id: 'k-2026-12-09-002',
      project: 'kmind',
      metadata: {},
    });
    const filePath = await store.write(asset);
    expect(filePath).toBe(path.join(dir, 'k-2026-12-09-002.md'));
  });
});

function sampleAsset(
  partial: Partial<KnowledgeAsset> & Pick<KnowledgeAsset, 'id' | 'project'>,
): KnowledgeAsset {
  return {
    id: partial.id,
    type: 'pitfall',
    title: 'test',
    project: partial.project,
    timestamp: '2026-12-09T00:00:00.000Z',
    status: 'draft',
    confidence: 0.9,
    expiresAt: null,
    ontologyClass: 'Pitfall',
    source: {
      terminal: 'manual',
      rawPath: 'manual/x.jsonl',
      capturedAt: '2026-12-09T00:00:00.000Z',
    },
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
    body: '## 现象\n\nx\n',
    metadata: partial.metadata ?? {},
  };
}
