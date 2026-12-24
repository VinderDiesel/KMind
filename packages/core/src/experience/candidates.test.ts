import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createVault } from '../storage/vault.js';
import {
  createExperienceCandidate,
  listExperienceCandidates,
  updateExperienceCandidate,
} from './candidates.js';
import { approveExperienceCandidate, rejectExperienceCandidate } from './review.js';
import { SqliteStore } from '../storage/sqlite-store.js';
import { OntologyRegistry } from '../ontology/ontology-registry.js';
import { loadOntology } from '../ontology/ontology-loader.js';
import { createAssetTypeRegistry } from '../asset-types/registry.js';

describe('experience candidates + review', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-cand-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('given candidate when create then lists as open', async () => {
    const vault = createVault(dir);
    await vault.init();
    const c = await createExperienceCandidate(vault, {
      title: 'Redis lock tip',
      content:
        '## 现象\nlock\n\n## 根因\nx\n\n## 正确做法\ny\n\n## 适用场景\nz\n\n## 适用边界\nb\n\n## 验证方式\nv\n',
      type: 'pitfall',
      language: 'typescript',
      industry: 'general',
    });
    expect(c.status).toBe('open');
    const list = await listExperienceCandidates(vault, { status: 'open' });
    expect(list.map((x) => x.id)).toContain(c.id);
  });

  it('given reject when open then status rejected', async () => {
    const vault = createVault(dir);
    await vault.init();
    const c = await createExperienceCandidate(vault, {
      title: 'skip me',
      content: '## 现象\na\n\n## 根因\nb\n\n## 正确做法\nc\n',
      type: 'pitfall',
      language: 'python',
    });
    const rejected = await rejectExperienceCandidate(vault, c.id, 'noise');
    expect(rejected.status).toBe('rejected');
  });

  it('given approve when open then writes personal knowledge card', async () => {
    const vault = createVault(dir);
    await vault.init();
    const store = new SqliteStore(vault.indexPath);
    await store.migrate();
    const registry = new OntologyRegistry();
    registry.load(await loadOntology(vault.ontologyDir));
    const assetTypes = await createAssetTypeRegistry(vault.assetTypesDir);

    const c = await createExperienceCandidate(vault, {
      title: 'TS narrow tip',
      content: [
        'TypeScript DTO 联合类型无法收窄时，给事件成员加判别字段 kind。',
        '',
        '## 适用场景',
        '前端与 BFF 共用 TypeScript DTO，多个事件成员只有可选字段差异，',
        'switch/控制流无法收窄，出现 Property does not exist 时套用本卡。',
        '',
        '## 适用边界',
        '仅适用于仓库内可改的 DTO；第三方包类型请写类型守卫包装，不要直接改 node_modules。',
        '无联合成员可区分时，应先拆类型再谈收窄。',
        '',
        '## 实现方式',
        '在 `packages/api/src/dto.ts` 的 `OrderEvent` 上增加判别字段 `kind`。',
        '背景：前端和 BFF 共用同一份 TypeScript DTO 时，若多个事件成员只有可选字段差异，',
        '控制流分析无法在 switch 分支里收窄，导致 Property does not exist。',
        '1. 给每个成员加 `kind: "created" | "paid" | "cancelled"` 字面量字段',
        '2. 使用 `switch (event.kind)` 收窄后再访问专属字段（例如 paidAt）',
        '3. 运行 `pnpm exec tsc -p packages/api` 与相关单测，确认无类型错误',
        '4. 在 OpenAPI / zod schema 同步增加 kind，避免运行时漂移',
        '',
        '## 注意事项',
        '仅适用于仓库内可改的 DTO；第三方包类型请写类型守卫函数包装，不要直接断言。',
        '若事件来自消息队列，还要保证生产者与消费者同时升级 schema，分阶段双写。',
        '',
        '## 红线规避',
        '禁止用 `as any` 强转绕过收窄；禁止把多个无关事件塞进同一 union 却不设 kind。',
        '禁止只在注释里写 kind 约定而不落进类型系统。',
        '完成后在 PR 描述里贴出 tsc 输出作为验证证据。',
        '',
        '## 验证方式',
        '运行 `pnpm exec tsc -p packages/api` 无报错，并在 PR 贴出输出。',
      ].join('\n'),
      type: 'best_practice',
      language: 'typescript',
      industry: 'general',
    });

    // First personal card: incremental hub gate may require related empty ok when peers=0
    const result = await approveExperienceCandidate(
      vault,
      { store, registry, assetTypes },
      c.id,
    );
    expect(result.candidate.status).toBe('approved');
    expect(result.assetId).toBeTruthy();
    const asset = await store.getAsset(result.assetId!);
    expect(asset?.project).toBe('personal');
    expect(asset?.metadata.language).toBe('typescript');
    store.close();
  });

  it('given update when patch language then persists', async () => {
    const vault = createVault(dir);
    await vault.init();
    const c = await createExperienceCandidate(vault, {
      title: 'x',
      content: '## 现象\na\n\n## 根因\nb\n\n## 正确做法\nc\n',
      type: 'best_practice',
      language: 'go',
    });
    const next = await updateExperienceCandidate(vault, c.id, {
      industry: 'fintech',
    });
    expect(next.industry).toBe('fintech');
  });
});
