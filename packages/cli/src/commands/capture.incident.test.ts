import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createAssetTypeRegistry,
  createVault,
  OntologyEvolver,
  OntologyRegistry,
  SqliteStore,
} from '@kmind/core';
import type { AppContext } from '../context.js';
import {
  cmdCapture,
  mergeIncidentLinks,
  parseIncidentOption,
} from './capture.js';

const QUALITY_BODY = `
事件复盘后把可复用教训挂到 incident，并用 derives_from 连上。

## 适用场景
事件复盘后要把可复用教训挂到 incident 卡时。

## 适用边界
只覆盖 derives_from 挂图；事件时间线本身仍写在 incident 卡。

## 验证方式
运行 CLI incident 测试，确认经验卡 links 含 derives_from。

## 实现方式
1. 在 \`packages/cli/src/commands/capture.ts\` 的 \`cmdCapture\` 增加 incident 挂图参数。
2. 调用 \`parseIncidentOption\` 校验 k-YYYY-MM-DD-NNN 并合并为 derives_from links。
3. 经验卡通过 links 指向事件卡，不新增关系枚举。

## 注意事项
- 事件卡只记录时间线、影响面、根因与证据，不写通用教训。
- 经验卡通过 --incident 挂到事件，需与 --links 去重。
- 增量写入时 links 同时满足挂图质量门禁。

## 红线规避
- **禁止**把整段复盘细节写进一张卡造成多主题。
- **禁止**改写旧卡，更正用 supersedes 建新卡。
- **禁止**跨库造边。
`;

describe('cmdCapture incident derives_from links', () => {
  let dir: string;
  let store: SqliteStore;
  let ctx: AppContext;

  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-cli-incident-'));
    const vault = createVault(path.join(dir, 'vault'));
    await vault.init();
    store = new SqliteStore(vault.indexPath);
    await store.migrate();
    const registry = new OntologyRegistry();
    const evolver = new OntologyEvolver(vault.ontologyDir, registry);
    const assetTypes = await createAssetTypeRegistry(vault.assetTypesDir);
    ctx = {
      vault,
      store,
      registry,
      evolver,
      assetTypes,
      json: true,
      vaultScope: 'project',
    };
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function capture(
    content: string,
    options: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const spy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true);
    try {
      await cmdCapture(ctx, content, options as Parameters<typeof cmdCapture>[2]);
      return JSON.parse(spy.mock.calls.map((c) => String(c[0])).join('')) as Record<
        string,
        unknown
      >;
    } finally {
      spy.mockRestore();
    }
  }

  it('given --incident when capturing lesson then asset links include derives_from', async () => {
    await capture(QUALITY_BODY, {
      project: 'demo',
      type: 'incident',
      title: '2026-11-18 预算裁剪故障',
    });
    const assets = await store.queryAssets({ project: 'demo', limit: 10 });
    const incident = assets.find((a) => a.type === 'incident');
    expect(incident).toBeTruthy();

    const out = await capture(`${QUALITY_BODY}
## 现象
预算裁剪后 pack 字符数膨胀。

## 根因
经验卡与事件卡共用同一正文，召回无法区分教训。

## 正确做法
经验卡单独写现象、根因与正确做法，并用 derives_from 挂事件。
`, {
      project: 'demo',
      type: 'pitfall',
      title: '预算裁剪经验卡',
      incident: incident!.id,
      links: JSON.stringify([
        { id: incident!.id, relation: 'derives_from' },
      ]),
    });
    expect(out.type).toBe('pitfall');

    const after = await store.queryAssets({ project: 'demo', limit: 10 });
    const lesson = after.find((a) => a.type === 'pitfall');
    expect(lesson).toBeTruthy();
    expect(lesson!.links).toEqual([
      { id: incident!.id, relation: 'derives_from' },
    ]);
  });

  it('given invalid incident id when capturing then rejects with suggestion', async () => {
    const stderr = vi
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`EXIT:${code}`);
    }) as never);
    try {
      await expect(
        cmdCapture(ctx, QUALITY_BODY, {
          project: 'demo',
          type: 'pitfall',
          title: 'invalid incident id card',
          incident: 'not-an-id',
        }),
      ).rejects.toThrow(/EXIT:/);
    } finally {
      stderr.mockRestore();
      exit.mockRestore();
    }
  });

  it('given parse/merge helpers then validates and dedupes', () => {
    expect(parseIncidentOption('k-2026-11-18-001, k-2026-11-18-001')).toEqual([
      'k-2026-11-18-001',
    ]);
    expect(() => parseIncidentOption('bad-id')).toThrow(/invalid incident ids/);
    const merged = mergeIncidentLinks(
      [{ id: 'k-2026-11-18-001', relation: 'derives_from' }],
      ['k-2026-11-18-001', 'k-2026-11-18-002'],
    );
    expect(merged).toEqual([
      { id: 'k-2026-11-18-001', relation: 'derives_from' },
      { id: 'k-2026-11-18-002', relation: 'derives_from' },
    ]);
  });
});
