# 平台接入指南（Platform Integration Guide）

> kmind 的平台接入统一由**平台描述符（platform descriptor）**驱动：
> `packages/core/src/platforms/builtins/*.yaml`。接入或定制一个 IDE 只需增改 YAML，无需写代码。
> 完整矩阵与各平台落盘路径见 [PLATFORM_MATRIX.md](./PLATFORM_MATRIX.md)。

## 描述符字段

```yaml
id: my-ide                      # 平台唯一 id（kebab-case）
label: My IDE                   # 展示名
docsUrl: https://example.com
install:
  kind: config-inject           # A=config-inject | B=cordis-patch | C=gateway/sidecar-only
  mcpConfigPath: "~/.my-ide/mcp.json"    # 用户级 MCP 配置（支持 ~）
  projectMcpConfigPath: ".my-ide/mcp.json" # 项目级（可选，两者都配则都写；项目级 pin vault）
  # clientRoots: true  # 仅当该平台全部 MCP 客户端都发 roots；Cursor 不可标
  # 全局 MCP 不 pin。Cursor / Qoder 装 hook，Hermes 装 middleware，DSH 装会话 cwd bridge，按当前项目注入 vaultPath
  format: json                  # json | yaml | toml
  mcpKeyPath: ["mcpServers"]    # kmind 键的父路径
sessions:                       # 会话采集来源（kmind ingest / compile / schedule 消费）
  - glob: "~/.my-ide/sessions/**/*.jsonl"
    format: plain-jsonl         # plain-jsonl | claude-jsonl | codex-jsonl | acp-jsonl | dsh-jsonl
    projectFrom: none           # none | path（目录名编码项目路径时）
verify:
  command: ["my-ide", "--version"]  # doctor 探测命令（可选）
```

## 用户覆盖

同名描述符可用 `~/.kmind/platforms/<id>.yaml` 覆盖（如全局 MCP 路径与发行版不一致），
`kmind plugin doctor <id>` 会报告实际生效路径。

## 接入命令

| 命令 | 作用 |
|:---|:---|
| `kmind setup agent <id>` | 一键：MCP 注入 + skills + AGENTS/CLAUDE 协议段 + doctor 验收（`--all` 装全部已检出平台，`--dry-run` 预览落盘计划） |
| `kmind plugin list` | 查看平台矩阵与检出状态 |
| `kmind plugin doctor <id>` | 台账/配置/round-trip 自检 |
| `kmind plugin uninstall <id>` | 按 `~/.kmind/plugins.json` 台账精确卸载 |
| `kmind skills install --all` | 仅安装 skills（所有支持平台） |
| `kmind skills install <id> --project` | Skills → `./.<tool>/skills/`（可随 git 共享） |

## 新增平台步骤

1. 在 `packages/core/src/platforms/builtins/` 新建 `<id>.yaml`（会话格式若无现成 parser 匹配，在 `packages/core/src/ingest/parsers.ts` 增加 format 分支 + 单测）；
2. 在 `packages/core/src/platforms/platforms.test.ts` 的 id 清单补一行；
3. 更新 [PLATFORM_MATRIX.md](./PLATFORM_MATRIX.md) 矩阵行；
4. 重建 core（`pnpm --filter @kmind/core build`，builtins YAML 由构建脚本拷入 dist）。

## Agent Skills

Bundled skills live in repo `skills/` (mirrored to `packages/cli/skills/` by `scripts/sync-skills.mjs` before `pnpm build`):

| Skill | Role |
|:---|:---|
| `kmind-capture` | High-quality vault writes (search → template capture) |
| `kmind-code-bridge` | Route structure Qs to Codegraph, experience Qs to KMind; optional code anchors on capture |
| `kmind-memory` | Cross-platform shared memory entry (`kmind_pack` → `kmind_capture` → `kmind_coverage`) |

| Terminal | Global skills dir |
|:---|:---|
| cursor | `~/.cursor/skills` |
| claude-code | `~/.claude/skills` |
| codex | `~/.codex/skills` |
| kiro | `~/.kiro/skills` |
| qoder | `~/.qoder/skills` |
| trae / trae-cn | `~/.trae-cn/skills` |
