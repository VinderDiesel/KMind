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

const BODY = `
写入分流按 project 决定目标库：项目名写入当前项目库，project=personal 写入个人经验库。

## 适用场景
MCP 同时打开项目库和个人经验库，且一次会话里既有本仓库决策、也有可跨项目复用的个人经验时。

## 适用边界
只覆盖 kmind_capture 按 project 切换 vault。经验词表、mine、digest 仍走个人库专用工具，不在本卡展开。

## 实现方式
1. 在 \`packages/mcp-server/src/handlers.ts\` 的 \`handleToolCall\` 中，当 project 为 personal 或工具名以 kmind_experience_ 开头时，把 vault、store、engine 切到个人库。
2. 项目名 capture 继续使用当前已定位的项目库，不因个人库同时打开而改写目标。
3. 成功回执写明 writeVault，便于核对实际落盘位置。
4. 个人库卡片编译进个人 index，项目库查询不应命中该卡片。

## 注意事项
- 个人库写入不得出现在项目 knowledge 目录，避免把通用经验误当成仓库决策。
- 项目库和个人库的 recall gate、质量门禁分别针对各自 vault 执行。
- 回执必须带实际 writeVault，不能只返回 captured true。
- 同一标题在两个库各写一次时，两边索引互不影响。

## 红线规避
- **禁止**把可迁移个人经验写进项目库冒充本仓库决策。
- **禁止**在已打开项目库时把项目卡静默写入个人库。
- **禁止**用进程工作目录猜测目标库。

## 验证方式
运行 \`pnpm exec vitest run packages/mcp-server/src/handlers.write-route.test.ts\`，确认项目名 capture 的 writeVault 等于项目库路径，project=personal 的 writeVault 等于个人库路径。
`;

describe('capture write routing', () => {
  let dir: string;
  let projectStore: SqliteStore;
  let personalStore: SqliteStore;
  let ctx: HandlerContext;
  let projectRoot: string;
  let personalRoot: string;

  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-write-route-'));
    projectRoot = path.join(dir, 'repo', '.kmind-knowledge');
    personalRoot = path.join(dir, 'personal');
    const projectVault = createVault(projectRoot);
    const personalVault = createVault(personalRoot);
    await projectVault.init();
    await personalVault.init();
    projectStore = new SqliteStore(projectVault.indexPath);
    personalStore = new SqliteStore(personalVault.indexPath);
    await projectStore.migrate();
    await personalStore.migrate();
    ctx = {
      vault: projectVault,
      store: projectStore,
      engine: createQueryEngine(projectVault, projectStore),
      autoApprove: ['*'],
      projectVaultPath: projectRoot,
      personalVaultPath: personalRoot,
      personalVaultAvailable: true,
      personalVault,
      personalStore,
      personalEngine: createQueryEngine(personalVault, personalStore),
      locateMode: 'explicit',
    };
  });

  afterEach(() => {
    projectStore.close();
    personalStore.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes project cards to the project vault and personal cards to the personal vault', async () => {
    const projectOut = JSON.parse(
      (
        await handleToolCall(
          'kmind_capture',
          {
            content: BODY,
            title: '项目卡留在项目库',
            type: 'best_practice',
            project: 'demo',
          },
          ctx,
        )
      ).content[0]!.text,
    ) as { captured?: boolean; writeVault?: string };

    const personalOut = JSON.parse(
      (
        await handleToolCall(
          'kmind_capture',
          {
            content: BODY.replace('项目卡留在项目库', '通用经验写入个人库'),
            title: '通用经验写入个人库',
            type: 'best_practice',
            project: 'personal',
          },
          ctx,
        )
      ).content[0]!.text,
    ) as { captured?: boolean; writeVault?: string; error?: string; reasons?: string[] };

    expect(projectOut.captured, JSON.stringify(projectOut)).toBe(true);
    expect(projectOut.writeVault).toBe(projectRoot);
    expect(personalOut.captured, JSON.stringify(personalOut)).toBe(true);
    expect(personalOut.writeVault).toBe(personalRoot);

    const projectAssets = await projectStore.queryAssets({ limit: 20 });
    const personalAssets = await personalStore.queryAssets({ limit: 20 });
    expect(projectAssets.some((a) => a.project === 'demo')).toBe(true);
    expect(projectAssets.some((a) => a.project === 'personal')).toBe(false);
    expect(personalAssets.some((a) => a.project === 'personal')).toBe(true);
  });
});
