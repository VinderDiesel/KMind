# 平台兼容矩阵

14 个内置平台描述符位于 `packages/core/src/platforms/builtins/*.yaml`；用户可用 `~/.kmind/platforms/<id>.yaml` 覆盖同名描述符。

## 形态定义

| 形态 | 说明 | 写入行为 |
|:---|:---|:---|
| **A** `config-inject` | 向平台自身 MCP 配置注入 `kmind` 服务键（支持用户级 `mcpConfigPath` 与项目级 `projectMcpConfigPath`，两者都配则都写） | 写平台配置文件（JSON/YAML/TOML），并备份 `<file>.kmind.bak` |
| **B** `cordis-patch` | 写入 profile 的 Cordis patch 文件（**顶层 YAML 数组**，每项 `{ id, name, config }`） | 追加 `id: mcp-kmind` 条目；保留其它条目与注释 |
| **C** `gateway` / `sidecar-only` | 只登记安装台账，不直接写平台配置 | 仅写 `~/.kmind/plugins.json` |

## 矩阵

| 平台 id | 形态 | MCP 配置落盘路径 | 权限/写入风险 | 会话来源（ingest） | doctor 检查项 |
|:---|:---|:---|:---|:---|:---|
| `openclaw` | A | `~/.openclaw/mcp.json`（JSON，键 `mcpServers.kmind`） | 改用户 mcp.json；先备份 `.kmind.bak`；技能目录 `~/.openclaw/skills` | `~/.local/state/openclaw/sessions/**/*.jsonl`（`claude-jsonl`） | ledger、detect、MCP `kmind` 键、skills 目录、sessions 父目录 |
| `hermes` | A | `~/.hermes/config.yaml`（YAML，键 `mcp_servers.kmind`）+ 插件 `~/.hermes/plugins/kmind-vault-path` | 改用户 config.yaml；保留其它键；middleware 按会话 cwd 注入 `vaultPath`；技能目录 `~/.hermes/skills` | `~/.hermes/sessions/**/*.jsonl`（`plain-jsonl`） | ledger、detect、MCP `kmind` 键、vault plugin、skills 目录、sessions 父目录 |
| `deepseek-harness` | B | `~/.dsh/profiles/{profile}/cordis.patch.yml`（profile 默认 `desktop`，`--profile` 可改）+ `./kmind-dsh-mcp/index.mjs` | 追加顶层数组条目 `id: mcp-kmind`（不 pin）；bridge 按 `session.header.cwd` 注入 `vaultPath`；保留其它条目与注释 | `~/.dsh/sessions/**/session.v4.jsonl.zstd`（`dsh-jsonl`） | ledger、detect、Cordis `id:mcp-kmind`、全局 pin、vault plugin、sessions 路径 |
| `magpie` | C (`gateway`) | `~/.magpie/mcp.json`（仅登记，不写） | 不写平台文件；网关自行拉取 | 无 | ledger、detect（路径存在或 CLI）、无 mcp 键要求 |
| `multica` | C (`sidecar-only`) | `~/.multica/mcp.json`（仅登记，不写） | 不写平台文件 | 无 | ledger、detect |
| `orca` | C (`sidecar-only`) | `~/Library/Application Support/Orca/mcp.json`（仅登记，不写） | 不写平台文件 | `~/Library/Application Support/Orca/terminal-history/**/meta.json`（`plain-jsonl`） | ledger、detect、sessions 父目录 |
| `trae` | A | 项目级 `.trae/mcp.json` + 全局 `~/.trae-cn/mcp.json`（键 `mcpServers.kmind`） | 项目级需 `--project-path`（或仓库内执行）；全局兜底 | 无 | ledger、detect、两个目标的 MCP `kmind` 键 |
| `cursor` | A | 全局 `~/.cursor/mcp.json`（不 pin）+ 项目级 `.cursor/mcp.json`（pin 本仓 `.kmind-knowledge`）+ 用户 hook `~/.cursor/hooks/kmind-inject-vault-path.mjs` | 改用户/项目 mcp.json 与 `hooks.json`；保留其它 server。Agent Host 不发 roots，全局 MCP 靠 hook 按会话 `workspace_roots` 注入 `vaultPath` | 无 | ledger、detect、两个目标的 MCP `kmind` 键、vault-path hook |
| `qoder` | A | `~/.qoder/mcp.json`（键 `mcpServers.kmind`）+ `settings.json` PreToolUse hook | 改用户 mcp.json 与 settings；hook 按会话 cwd 注入 `vaultPath` | `~/.qoder/sessions/**/*.jsonl`（`plain-jsonl`） | ledger、detect、MCP `kmind` 键、vault-path hook、sessions 父目录 |
| `qoder-cn` | A | `~/.qoder-cn/mcp.json`（键 `mcpServers.kmind`）+ `settings.json` PreToolUse hook | 同 qoder；IDE MCP host 不发 roots | `~/.qoder-cn/sessions/**/*.jsonl`（`plain-jsonl`） | ledger、detect（`~/.qoder-cn` 存在）、MCP `kmind` 键、vault-path hook、sessions 父目录 |
| `trae-cn` | A | 项目级 `.trae/mcp.json` + 全局 `~/.trae-cn/mcp.json`（键 `mcpServers.kmind`） | 同 `trae`；为 CN 桌面版显式入口 | 无（会话存于内部存储，仅拾取未来 `~/.trae-cn/sessions/**/*.jsonl`） | ledger、detect（`~/.trae-cn` 或 App Support/Trae CN）、两个目标的 MCP `kmind` 键 |
| `claude-code` | A | 项目级 `.mcp.json`（键 `mcpServers.kmind`；**不碰** `~/.claude.json`） | 必须 `--project-path` 或在目标仓库内执行；技能目录 `~/.claude/skills` | 无 | ledger、detect（verify `claude` 或项目配置存在）、MCP `kmind` 键 |
| `codex` | A | `~/.codex/config.toml`（TOML 段 `[mcp_servers.kmind]`） | **文本级追加**，保留注释与其它表；卸载仅删 kmind 段 | 无 | ledger、detect、TOML 段存在 |
| `kiro` | A | `~/.kiro/settings/mcp.json`（键 `mcpServers.kmind`，不 pin） | 改用户 mcp.json；hook 不能改写入参。客户端若发 roots 则跟随；否则仅当 MCP 进程 cwd 落在项目内才 `locateMode=cwd`，否则要求显式 `vaultPath` | 无 | ledger、detect、MCP `kmind` 键、全局 pin |

## 平台注意事项

- **dsh `cordis.patch.yml`**：文件必须是**顶层数组**（非对象）；每条是 Cordis loader entry `{ id, name, config }`。`kmind plugin uninstall deepseek-harness` 仅删除台账记录的 `id:mcp-kmind` 项，其它 entry 与注释原样保留。
- **dsh 会话**：写入 zstd 压缩的 v4 事件流，**单个文件包含多帧（one zstd frame per batch）**；`session.v4.jsonl.zstd` 需按多帧解压后再解析（`format: dsh-jsonl`）。
- **orca**：路径含空格（`Application Support`），所有路径处理必须 `path.join` / `expandUserPath`，禁止手写拼接斜杠。
- **技能目录**：安装时复制 `kmind-*` 技能文件夹；卸载只删 `kmind-` 前缀目录，不动用户其它 skill。
- **台账**：`~/.kmind/plugins.json` 记录每个平台写过的 `files`（路径 + `keysWritten`）、`skillsDirs` 与 `sessionSources`；`uninstall` 完全按台账精确删除。

## 安装与验证

```bash
kmind plugin list                    # 6 平台 detect + 安装状态
kmind plugin install <id> --dry-run  # 预演：不写文件、不写台账
kmind plugin install <id>            # 写 MCP 配置 + 技能 + 台账 + 自动接入 ingest
kmind plugin doctor <id> [--http]    # 校验配置/技能/会话路径；--http 探测 :7822/health
kmind plugin uninstall <id>          # 只删台账记录的键与 kmind-* 技能
```

未知平台或需覆写路径时，在 `~/.kmind/platforms/<id>.yaml` 放置同名描述符。
