import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createKnowledgeAsset, resetFactoryCounters } from '@kmind/shared';
import { SqliteStore } from '../storage/sqlite-store.js';
import { moduleOverview, suggestLinks } from './link-suggest.js';

describe('link suggestions and module overview', () => {
  let dir: string;
  let store: SqliteStore;

  beforeEach(async () => {
    resetFactoryCounters();
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-links-'));
    store = new SqliteStore(path.join(dir, 'index.db'));
    await store.migrate();
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('given two unlinked cards sharing two symbols when suggesting then a related edge is proposed', async () => {
    const body = '调用 `retrieveCards` 与 `buildContextPack`。';
    await store.upsertAsset(createKnowledgeAsset({ id: 'k-2026-12-06-001', title: 'A', body }));
    await store.upsertAsset(createKnowledgeAsset({ id: 'k-2026-12-06-002', title: 'B', body }));
    const suggestions = await suggestLinks(store);
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]?.sharedEntities.length).toBeGreaterThanOrEqual(2);
  });

  it('given anchors under a module when asking for an overview then only those cards return', async () => {
    await store.upsertAsset(
      createKnowledgeAsset({
        id: 'k-2026-12-06-001',
        title: 'core card',
        body: '## 代码锚点\n- `packages/core/src/query/retrieve.ts` · `retrieve`',
      }),
    );
    await store.upsertAsset(
      createKnowledgeAsset({
        id: 'k-2026-12-06-002',
        title: 'cli card',
        body: '## 代码锚点\n- `packages/cli/src/index.ts` · `main`',
      }),
    );
    const overview = await moduleOverview(store, 'packages/core');
    expect(overview.map((c) => c.id)).toEqual(['k-2026-12-06-001']);
  });
});
