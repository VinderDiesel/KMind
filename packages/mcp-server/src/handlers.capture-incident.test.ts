import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createQueryEngine,
  createVault,
  SqliteStore,
} from '@kmind/core';
import { handleToolCall, type HandlerContext } from './handlers.js';

const QUALITY_BODY = `
## 实现方式
1. 在 \`packages/cli/src/commands/capture.ts\` 的 \`cmdCapture\` 增加 incidentIds 合并逻辑。
2. 调用 \`kmind_capture\` 时校验 k-YYYY-MM-DD-NNN 并合并为 derives_from links。
3. 经验卡通过 links 指向事件卡，不新增关系枚举。

## 注意事项
- 事件卡只记录时间线、影响面、根因与证据，不写通用教训。
- 经验卡通过 incidentIds 挂到事件，需与 links 去重。
- 增量写入时 links 同时满足挂图质量门禁。

## 红线规避
- **禁止**把整段复盘细节写进一张卡造成多主题。
- **禁止**改写旧卡，更正用 supersedes 建新卡。
- **禁止**跨库造边。
`;

function parsePayload(wrapped: {
  content: Array<{ type: string; text: string }>;
}): Record<string, unknown> {
  return JSON.parse(wrapped.content[0]!.text) as Record<string, unknown>;
}

describe('kmind_capture incidentIds', () => {
  let dir: string;
  let store: SqliteStore;
  let ctx: HandlerContext;

  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-mcp-incident-'));
    const vault = createVault(path.join(dir, 'vault'));
    await vault.init();
    store = new SqliteStore(vault.indexPath);
    await store.migrate();
    const engine = createQueryEngine(vault, store);
    ctx = { vault, engine, store, autoApprove: ['kmind_capture'] };
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('given incidentIds when capturing lesson then links include deduped derives_from', async () => {
    const incidentOut = parsePayload(
      await handleToolCall(
        'kmind_capture',
        {
          content: QUALITY_BODY,
          project: 'demo',
          type: 'incident',
          title: '2026-11-18 预算裁剪故障',
        },
        ctx,
      ),
    );
    expect(incidentOut.captured).toBe(true);
    const assets = await store.queryAssets({ project: 'demo', limit: 10 });
    const incident = assets.find((a) => a.type === 'incident');
    expect(incident).toBeTruthy();

    const lessonOut = parsePayload(
      await handleToolCall(
        'kmind_capture',
        {
          content: `${QUALITY_BODY}
## 适用场景
事件复盘后要把可复用教训挂到 incident 卡时。

## 适用边界
只覆盖 incidentIds 去重挂图；事件时间线仍留在 incident 卡。

## 验证方式
运行 MCP incident 测试，确认 pitfall links 含 derives_from。
`,
          project: 'demo',
          type: 'pitfall',
          title: '预算裁剪经验卡',
          incidentIds: [incident!.id, incident!.id],
          links: [{ id: incident!.id, relation: 'derives_from' }],
        },
        ctx,
      ),
    );
    expect(lessonOut.captured).toBe(true);

    const after = await store.queryAssets({ project: 'demo', limit: 10 });
    const lesson = after.find((a) => a.type === 'pitfall');
    expect(lesson?.links).toEqual([
      { id: incident!.id, relation: 'derives_from' },
    ]);
  });

  it('given invalid incidentIds when capturing then returns invalid_args', async () => {
    const out = parsePayload(
      await handleToolCall(
        'kmind_capture',
        {
          content: QUALITY_BODY,
          project: 'demo',
          type: 'pitfall',
          title: 'invalid incident card',
          incidentIds: ['bad-id'],
        },
        ctx,
      ),
    );
    expect(out.error).toBe('invalid_args');
    expect(out.suggestion).toBe('incident ids must be k-YYYY-MM-DD-NNN');
  });
});
