# MCP 目录提交物料

用于把 KMind 提交到 MCP 目录（glama / Smithery / awesome-mcp-servers）。元数据源以仓库根 `server.json` 为准。

## 元数据字段

| 字段 | 值 |
|:---|:---|
| name | `io.github.VinderDiesel/kmind` |
| version | `0.1.0`（发布时同步 package.json） |
| 定位 | Local-first shared memory layer for AI coding terminals |
| repository | https://github.com/VinderDiesel/KMind |
| transport | `stdio`：`kmind mcp-serve`（或用 `--vault <path>` 指定项目库） |
| 关键工具 | `kmind_pack` / `kmind_capture` / `kmind_search` / `kmind_coverage` / `kmind_recall_stats` / `kmind_recall_feedback` |

## 提交前检查（必须全部通过）

- [ ] `pnpm build` 成功，`node packages/cli/dist/index.js --help` 可运行。
- [ ] `node packages/cli/dist/index.js mcp-serve` 可由 MCP 客户端通过 stdio 拉起，`tools/list` 返回 `kmind_pack` / `kmind_capture`。
- [ ] `docs/MCP_TOOLS.md` 工具表与 `packages/mcp-server/src/tools.ts` 一致（名称、effect、参数）。
- [ ] `README.md` 的三种接入与 `docs/PLATFORM_MATRIX.md`、`docs/TROUBLESHOOTING.md` 链接可访问。
- [ ] 仓库含 LICENSE（Apache-2.0）、示例截图（`docs/images/`）与可复现的最小快速开始（`kmind init` → `kmind capture` → `kmind pack`）。
- [ ] 无密钥、无用户 vault 数据进入示例或截图（用临时 vault 生成）。

## 各目录提交字段

### glama

- 入口：仓库 URL（自动探测 `server.json` / README）。
- 必需信息：工具列表说明、安装命令、运行命令（`kmind mcp-serve`）、截图（UI 或终端 `kmind pack` 输出）。
- 审核关注：工具是否只读声明清晰（`effect: read|write`）、是否含危险写入说明（KMind 写入仅本地 vault + audit）。

### Smithery

- 提交 `server.json` 与仓库地址；补充运行环境（Node >= 20、本地目录权限）。
- 说明需要先 `kmind init` 或设置 `KMIND_VAULT`；支持 `--vault`。
- 提供 stdio 启动示例与 MCP 客户端配置片段。

### awesome-mcp-servers

- 一个 PR：在对应分类（Knowledge & Memory）添加一行：
  `- [KMind](https://github.com/VinderDiesel/KMind) — Local-first shared memory layer across AI coding terminals (decisions, pitfalls, architecture) via MCP.`
- 分类与格式遵循该仓 CONTRIBUTING；不重复已有条目。

## 截图清单

1. `kmind pack "<场景>" --detail brief` 输出（含 `applicability` / `nextQueries`）。
2. `kmind ui` 统计页（`recall空手` / `recall落地` 与融合图谱）。
3. `kmind plugin list` 六平台状态。
