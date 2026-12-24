import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createKnowledgeAsset, resetFactoryCounters } from '@kmind/shared';
import { SqliteStore } from '../storage/sqlite-store.js';
import { buildContextPack } from './context-pack.js';
import {
  applicabilityAllows,
  normalizeCodeContext,
  parseDiffPaths,
} from './code-context.js';

describe('parseDiffPaths', () => {
  it('given a unified diff when parsing then touched paths are unique and normalized', () => {
    const diff = [
      'diff --git a/src/a.ts b/src/a.ts',
      '+++ b/src/a.ts',
      'diff --git a/src/b.ts b/src/b.ts',
      '+++ b/src/b.ts',
    ].join('\n');
    expect(parseDiffPaths(diff)).toEqual(['src/a.ts', 'src/b.ts']);
  });
});

describe('applicabilityAllows', () => {
  it('given declared paths that miss the touched file when checking then the card is rejected', () => {
    resetFactoryCounters();
    const asset = createKnowledgeAsset({ id: 'k-2026-12-05-001' });
    asset.metadata = { applicability: { paths: ['packages/cli/'] } };
    expect(applicabilityAllows(asset, ['packages/core/src/query/retrieve.ts'])).toBe(false);
    expect(applicabilityAllows(asset, ['packages/cli/src/index.ts'])).toBe(true);
  });
});

describe('code context pack', () => {
  let dir: string;
  let store: SqliteStore;

  beforeEach(async () => {
    resetFactoryCounters();
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-code-'));
    store = new SqliteStore(path.join(dir, 'index.db'));
    await store.migrate();
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('given only a file path when packing then the card anchored on that file is the focus', async () => {
    await store.upsertAsset(
      createKnowledgeAsset({
        id: 'k-2026-12-05-001',
        title: '检索融合',
        body: '## 代码锚点\n- `packages/core/src/query/retrieve.ts` · `retrieve`',
      }),
    );
    await store.upsertAsset(
      createKnowledgeAsset({
        id: 'k-2026-12-05-002',
        title: '无关卡片',
        body: '发布流程 checklist。',
      }),
    );
    const pack = await buildContextPack(store, {
      files: ['packages/core/src/query/retrieve.ts'],
      embedder: null,
      filterStale: false,
      codegraphEnabled: false,
    });
    expect(pack.focus?.id).toBe('k-2026-12-05-001');
    expect(pack.codeContext?.files).toEqual(['packages/core/src/query/retrieve.ts']);
  });

  it('given more than twenty files when normalizing then the list is capped', () => {
    const files = Array.from({ length: 25 }, (_, i) => `src/f${i}.ts`);
    expect(normalizeCodeContext({ files }).files).toHaveLength(20);
  });
});
