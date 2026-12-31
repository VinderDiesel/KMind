# KMind

**你的 AI 编程工具会忘记一切，KMind 不会。**

kmind 是 Agent 的项目长期记忆与决策台账——冷启动与试错成本的第一止血点：
**一次召回替代几十轮探索；一张坑卡省一段弯路。**

Local-first, AI-native knowledge compounding system.  
Unify Claude Code, Cursor, Qoder, Codex & Kiro sessions into a queryable knowledge graph via MCP.

[![Node](https://img.shields.io/badge/node-%3E%3D20-brightgreen)](https://nodejs.org)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)
[![MCP](https://img.shields.io/badge/MCP-Compatible-purple)](https://modelcontextprotocol.io)

### Agent 一句话安装或更新（Cursor / Qoder / Kiro / Hermes / DeepSeek Harness…）

把下面整段复制给你当前的 AI Agent。首次安装和后续更新都走同一段；人只需在结束后 **Reload Window / 重启 Agent** 一次：

```text
请把 KMind 安装或更新到本机，并接入当前 Agent：若本机还没有 kmind 源码仓，先 clone git@git.frontnode.net:di/kmind.git；若已有源码仓，在该仓执行 git pull。然后在 kmind 仓执行 `pnpm install && pnpm build`，确保 `~/.local/bin` 在 PATH 且 `kmind --help` 可用。接着回到当前业务仓根目录执行 `kmind setup agent <本IDE：trae|trae-cn|cursor|qoder|qoder-cn|claude-code|codex|kiro|hermes|deepseek-harness|openclaw>`（重跑同一命令即可更新 MCP、skills、会话定位组件和 AGENTS/CLAUDE 协议段，并完成 doctor 自检），再 `kmind plugin doctor <本IDE>` 与 `kmind status`。全局 MCP 不要写 `--vault` pin；当前会话应定位到本仓 `.kmind-knowledge/`，定位失败时项目工具必须传 `vaultPath`，不要改查个人库，也不要手改 mcp.json。最后告诉我需要 Reload Window / 重启 Agent。之后写代码前按 AGENTS.md 触发信号表先 `kmind_pack`（场景词、brief 一次），定案后先完整回复用户。仅在随后进入知识库整理时才写「本次对话任务已结束。」再提示整理（不影响代码功能，可离开或等待），然后 `kmind_capture_suggest`→`kmind_capture`。没有后续知识库流程时不要写这句。
```

示例（Cursor）：把 `<本IDE：…>` 换成 `cursor`。Qoder CN 用 `qoder-cn`，Hermes 用 `hermes`，DeepSeek Harness 用 `deepseek-harness`。已装过 CLI 时仍先更新源码并 `pnpm build`，再重跑 `kmind setup agent`。

### 三种接入方式

| 方式 | 命令 | 适用 |
|:---|:---|:---|
| **Agent 一键接入（推荐）** | `kmind setup agent <id> [--all]` | MCP 配置 + skills + AGENTS/CLAUDE 协议段 + doctor round-trip 一次完成（`trae` / `cursor` / `qoder` / `claude-code` / `codex` / `kiro` / `openclaw` / `hermes` / `deepseek-harness` / `magpie` / `multica` / `orca`；trae、claude-code 走项目级 `.trae/mcp.json` / `.mcp.json`） |
| Skills 市场 | `npx skills add kmind` | 只要 skill 指令（`kmind-memory` / `kmind-capture` / `kmind-code-bridge`），MCP 已有 |
| 平台插件一键装 | `kmind plugin install <platform>` | 自动写 MCP 配置 + 技能目录 + 台账（同上 12 平台） |
| 手写 MCP json | 平台配置 `mcpServers.kmind = { command: "kmind", args: ["mcp-serve"] }` | 其他 MCP 客户端或自定义 URL |

各平台落盘路径、权限与风险见 [docs/PLATFORM_MATRIX.md](docs/PLATFORM_MATRIX.md)；接入后排查见 [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md)。

---

## 目录

1. [问题与定位](#问题与定位)
2. [核心特性](#核心特性)
3. [快速开始](#快速开始)
4. [团队共享知识库](#团队共享知识库)
5. [知识初始化 Bootstrap](#知识初始化-bootstrap)
6. [Agent 日常工作流](#agent-日常工作流)
7. [质量闸门](#质量闸门)
8. [架构概览](#架构概览)
9. [CLI 命令](#cli-命令)
10. [MCP 工具](#mcp-工具)
11. [知识资产类型](#知识资产类型)
12. [数据存储](#数据存储)
13. [本地知识 UI](#本地知识-ui)
14. [自动整理 Schedule](#自动整理-schedule)
15. [Monorepo 与平台接入](#monorepo-与平台接入)
16. [开发](#开发)
17. [文档索引](#文档索引)
18. [Roadmap](#roadmap)

---

## 问题与定位

你花两小时在 Claude Code 里解决了 PostgreSQL advisory lock 死锁。三周后在 Cursor 里再遇到类似场景，又从零开始。

| 痛点 | 表现 |
|:---|:---|
| 知识随会话消亡 | 每次 AI 编程会话都在产生知识，绝大多数被丢弃 |
| 知识孤岛 | Claude Code 的架构决策，Cursor 不知道；Codex 的踩坑，Qoder 无法访问 |
| 数据主权缺失 | 多数方案把知识锁在云端，无法导出、无法审计 |
| 假完整 | Agent 写一张总览就宣称「系统整理完」 |

**KMind**：本地优先、多终端统一、AI 原生的知识复利系统。  
智能飞轮：**聪明写入 → 结构化召回 → 可度量进化**（见 [ADR-002](docs/adr/002-intelligence-flywheel.md)）。  
首次整理推荐 `kmind bootstrap wizard`（LLM 写卡 + 可选 autoReview 升知识）；是否完整只认 `kmind_coverage`（见 [ADR-004](docs/adr/004-knowledge-bootstrap-hybrid.md)）。

---

## 核心特性

| 特性 | 说明 |
|:---|:---|
| **多平台一键接入** | 平台描述符接入 Trae、Cursor、Qoder、Claude Code、Codex、Kiro、DSH 等 14 个平台；`kmind setup agent <id>` 一条命令，新增平台只需加一个 YAML |
| **MCP + Skills 原生** | `kmind setup` 一键写入 MCP + Skills；`kmind-capture` / `kmind-code-bridge` |
| **团队项目 Vault** | `kmind setup`（git 仓内）→ `.kmind-knowledge/`；知识随 git 流动；hooks 自动 reindex |
| **Bootstrap 知识初始化** | `bootstrap wizard` 一键向导；LLM 写卡 + autoReview 升知识（跳过则草稿默认搜不到）；coverage 验收 |
| **九类知识资产** | problem / outcome / problem_solution / best_practice / architecture_design / tool_usage / pitfall / code_snippet / process_spec + `concept` / `incident`（事件/经验二元模型） |
| **知识图谱 + 本体** | 实体 / 概念 / 关系；本体 Schema 可扩展；双图边界见 [ADR-003](docs/adr/003-dual-graph-boundary.md) |
| **混合检索 + Context Pack** | 全文 + 结构化 + 图谱 + 向量；`kmind_pack` 主卡+邻域+锚点；披露预算 `--max-chars` 自动停止裁剪（只读） |
| **失败归因 + 任务级评估** | `recall-feedback --cause` → `recall-stats.causeBreakdown` → evolution `feedback` 待办；`kmind eval run` 时间切分（防泄漏）+ 三层消融 |
| **知识卡时效** | 默认检索隐藏废弃、过期、已被替代的卡；`--as-of` 看当时仍有效的卡；写入只给建议，不自动改旧卡 |
| **Coverage 验收** | 整理某系统后必须 `kmind_coverage`；仅 `complete=true` 可宣称完整 |
| **数据本地化** | Markdown + SQLite，零云端依赖；个人 `~/.kmind` 或项目 `.kmind-knowledge/` |
| **导出 / 导入** | `tar.gz` 或 git 目录；merge + 冲突策略 |
| **本地只读 UI** | `kmind ui`：Ego 阅读 / Global 巡检 |

---

## 快速开始

### 环境要求

- Node.js **20+**
- [pnpm](https://pnpm.io) **9+**（本仓库 pnpm workspace；当前 `packageManager` 为 pnpm 12）

### 从源码安装（当前推荐）

```bash
git clone git@git.frontnode.net:di/kmind.git
cd KMind
pnpm install
pnpm build
```

`pnpm build`（以及已有 `dist` 时的 `pnpm install`）会把 CLI 链到全局：

- 符号链接：`~/.local/bin/kmind` → `packages/cli/dist/index.js`
- 并尽量执行 `pnpm link --global`（`@kmind/cli`）

```bash
kmind --help
```

找不到命令时，把 `~/.local/bin` 加入 PATH：

```bash
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc && source ~/.zshrc
```

仓库内也可用：`pnpm kmind <command>` 或 `pnpm link:cli`。

### 一键接入（推荐）

在**业务 git 仓库**根目录：

```bash
kmind setup          # 创建 .kmind-knowledge/ + 钉死 Cursor MCP + Skills + AGENTS/hooks
kmind status         # 一眼看 vault / MCP 钉死 / daemon；给出下一步
# 然后 Reload Window / 重启 Agent
```

- git 仓内默认走**项目 vault**；无 git 时走个人 `~/.kmind`
- 强制：`kmind setup --project` / `kmind setup --personal`
- 其它终端：`kmind setup agent <id>`（trae / cursor / qoder / claude-code / codex / kiro / deepseek-harness 等，`kmind plugin list` 查看全部）
- 装完后用 MCP `kmind_status` 确认 `vaultPath` 指向 `.kmind-knowledge/`

### Vault 解析顺序

1. `--vault <path>`
2. 向上查找 `.kmind-knowledge/config.yaml`
3. 回退 `~/.kmind`

### 进阶：拆分命令

`setup` 等价于编排下列步骤（一般不必手跑）：

```bash
kmind init --project                 # 或 kmind init（个人）
kmind setup agent cursor             # MCP 注入 + skills + 协议段 + doctor
kmind plugin list                    # 平台接入矩阵
kmind skills install --all           # 仅安装 skills
```

不加 `--project` 时 MCP 常因 cwd 落到 `~/.kmind`；`project=` 过滤 ≠ vault 隔离。

### 启动 MCP（可选）

日常由 IDE **按需拉起** stdio，一般不必常驻。

```bash
kmind mcp-serve --daemon          # 后台 HTTP → http://127.0.0.1:7822/mcp
kmind mcp-serve --status          # 含 /health 探活
kmind mcp-serve --stop
kmind mcp-serve --http            # HTTP 前台
kmind mcp-serve --stdio           # stdio 前台
```

### 开始对话

> 「搜索我之前关于 PostgreSQL 死锁的踩坑」  
> 「把这次架构决策沉淀到 KMind」  
> 「用 bootstrap 盘点这个仓库，按组 delegate 深挖」

CLI 示例：

```bash
kmind capture "PostgreSQL advisory lock 死锁，改用 Redis" --type pitfall --title "advisory lock 死锁"
kmind search "advisory lock"
kmind pack --id k-2026-10-19-001
kmind coverage --project my-app
```

---

## 团队共享知识库

解决「同仓多人各自踩坑、重复造轮子 / 重复建相似表」：知识进业务仓，随 `git pull` / PR 共享。

```bash
# 业务仓根（需已是 git 仓库）
kmind setup
git add .kmind-knowledge AGENTS.md CLAUDE.md .githooks .github/copilot-instructions.md
git commit -m "chore: add team KMind project vault"
```

**进 git**：`knowledge/`、`ontology/`、`asset-types/`、`config.yaml`、`FEATURE_TREE.md`、`.gitignore`  
**禁止进 git**：`raw/`、`index.db`、`audit/`、`run/`、会话全文、密钥

| 行为 | 谁做 | 说明 |
|:---|:---|:---|
| 查知识 | Agent / MCP | 写模块前 `kmind_pack`；须 `kmind setup`（或 `kmind setup agent <id>`）钉死 vault |
| 拉同事知识 | `git pull` | hooks：`post-merge` / `post-checkout` → `reindex` |
| 沉淀 | Agent 定案后 capture | 落盘 `knowledge/`；`pre-commit` stage 允许路径 |
| 推送 | 照常 `git push` | **不**静默 push |

资产 id：`k-YYYY-MM-DD-NNN-<4hex>`（可用 `KMIND_AUTHOR` 固定后缀）。  
`FEATURE_TREE.md` 在 vault 根维护（`init --project` / `feature-tree ensure`），整理时对照 `todo`→`done`+资产 id。

验收：[docs/TEAM_VAULT_ACCEPTANCE.md](docs/TEAM_VAULT_ACCEPTANCE.md)。Agent 全局规范：根目录 [AGENTS.md](AGENTS.md)。

---

## 知识初始化 Bootstrap

面向「整理某系统 / 全项目首次盘点」。**推荐一条命令走完向导**；写入走与个人经验库相同的 autoReview：定义了才升为可检索知识，跳过则只留草稿且默认搜不到。**Bootstrap / DigPacket ≠ complete**，验收只认 `kmind coverage`。

### 推荐：向导一键初始化

```bash
# 项目 vault（若尚未创建）
kmind init --project

# 交互向导：project → LLM → 自动 review → 可选写入 / 演练 / 只出计划
kmind bootstrap wizard
# 或预填：
kmind bootstrap wizard --project my-app --repo .
```

向导步骤：

1. **项目名 / 仓库路径** — 禁止 `global`
2. **LLM**（可跳过）— provider / API Key 环境变量名 / model；密钥不落盘
3. **自动 review**（可跳过）— 写入 `bootstrap.autoReview`；跳过则 `--write` 产出的卡保持 `draft`，默认检索会过滤
4. **写入模式** — 正式写库 / 演练 dry-run / 只出 Dig 计划 / 稍后再跑

通过 autoReview 的卡升为 `reviewed`（可检索）；未通过或未定义 review 的卡带 `bootstrapTaskId`，与个人 mine 草稿一样不进默认 search/pack。

### CI / 脚本：非交互写入

```bash
# 演练：LLM 扫描 + 质量闸门，不写盘
kmind bootstrap run --project my-app --repo . --dry-run --max-tasks 3

# 正式写入（需事先配置 llm + 可选 bootstrap.autoReview）
kmind bootstrap run --project my-app --repo . --write
kmind bootstrap run --project my-app --repo . --write --group packages/core --max-tasks 5
kmind bootstrap run --project my-app --repo . --write --provider openai --model gpt-4o-mini
kmind bootstrap run --project my-app --repo . --write \
  --provider openai-compatible --base-url https://gateway/v1 --model deepseek-chat

kmind coverage --project my-app
```

写入规则：LLM 卡片先过 Zod 与锚点限定，再走与 `kmind capture` **同一质量闸门**；失败时做一次 repair，仍失败则跳过。低置信卡（默认 `<0.55`）不写入。随后按 `bootstrap.autoReview` 决定是否升知识。收尾生成确定性总览 hub。

### LLM 配置（也可在向导内完成）

```bash
kmind llm set --provider openai --model gpt-4o-mini
kmind llm provider          # TTY 交互
export OPENAI_API_KEY=sk-...
kmind llm status && kmind llm test
```

| 配置键 | 说明 |
|:---|:---|
| `llm.provider` | `ollama` / `openai` / `openai-compatible` / `anthropic` / `azure-openai` |
| `llm.model` | 空 = 未配置，`--write` 会直接报错 |
| `llm.baseUrl` | `openai-compatible` 与 `azure-openai` 必填 |
| `llm.apiKeyEnv` | 密钥环境变量名；**不存密钥** |
| `bootstrap.autoReview` | 与 `experience.autoReview` 同构；向导定义后才启用自动升知识 |

### 人工 / Agent 深挖（可选）

```bash
kmind bootstrap preview --project my-app --repo .
kmind bootstrap delegate --project my-app --repo . --group packages/core --json
kmind bootstrap status --project my-app
kmind bootstrap mark --project my-app --task dig-… --status done --asset k-…
kmind capture "…" --type architecture_design --bootstrap-task dig-…
```

| 能力 | 说明 |
|:---|:---|
| 向导入口 | `kmind bootstrap wizard`（TTY） |
| 规则 overlay | vault `bootstrap-rules.yaml` |
| 进度 | `audit/bootstrap-progress.json`（勿提交 git） |
| 自动升知识 | `bootstrap.autoReview`；未定义 → 草稿默认搜不到 |
| Evolution | `todo` DigTask → 队列 `source=bootstrap` |

MCP：`kmind_bootstrap_preview` / `status` / `mark` / `delegate`；capture 可带 `bootstrapTask`。细则：[ADR-004](docs/adr/004-knowledge-bootstrap-hybrid.md)、[ADR-005](docs/adr/005-cli-llm-knowledge-build.md)。

---

## Agent 日常工作流

| 场景 | 顺序 |
|:---|:---|
| **需求评估** | `kmind_search`/`kmind_pack`：组合 `process_spec` + `architecture_design` + `best_practice` + `pitfall`（+ 相关 `problem`） |
| **功能问答** | 召回 `tool_usage` / `process_spec` / `code_snippet` / `best_practice`，再作答 |
| **案例分析** | 沿 `problem` → `problem_solution`（solves）→ `outcome`（verifies），旁路 `pitfall` |
| **架构设计** | `architecture_design` + `best_practice` + `pitfall` + 必要 `code_snippet`；推翻旧论须 `supersedes` |
| **写代码前** | `kmind_pack` / `kmind_search`（防重复造轮子 / 重复建表）。默认不返回已废弃、已过期、已被替代的卡 |
| **定案后** | 先完整回复用户。仅在随后进入知识库整理时才写「本次对话任务已结束。」再提示整理（不影响代码功能，可离开或等待）；然后 `kmind_capture_suggest` → `kmind_capture`（用户不必说「记一下」；选对九类 type）。没有后续知识库流程时不要写这句 |
| **首次整理系统** | `kmind bootstrap wizard`（推荐）；或 `bootstrap run --write` → **coverage** |
| **查代码结构** | Codegraph（`codegraph_explore`）；决策/业务/踩坑仍走 KMind（ADR-003） |

禁止只捞架构总览作答；九类资产按场景组合使用（见 `AGENTS.md` §3、Skill `kmind-code-bridge`）。

Skills：`kmind-capture`、`kmind-code-bridge`（仓库 `skills/`；`setup agent` / `skills install` 分发）。

---

## 质量闸门

写入侧防污染，验收侧防假完整：

1. **Session 双闸门**：`compileSessions=false` 且未设 `KMIND_COMPILE_SESSIONS=1` 时，`raw/sessions/` **永不**升知识  
2. **管线质量闸**：明细 + 一卡一事 + 禁止 `project=global`；架构/流程须**代码锚点**  
3. **增量默认挂图**：project 已有资产时，capture 须 `related` / `links` 接到总览或邻卡  
4. **Coverage**：仅 `complete=true` / `claimCompleteAllowed=true` 可宣称整理完毕；断锚点、过期卡否决 complete  
5. **Bootstrap 红线**：未定义 autoReview 时写入只留草稿（默认搜不到）；delegate / DigPacket 不能当 complete  

```bash
kmind lint
kmind coverage --project my-app
kmind purge-sessions --dry-run
kmind evolution scan
kmind evolution status
```

---

## 架构概览

```
┌─────────────────────────────────────────────────────────────┐
│                   AI 编程终端层                              │
│  Claude Code │ Cursor │ Qoder │ Codex │ Kiro │ ...          │
└──────────────────────┬──────────────────────────────────────┘
                       │ MCP / Skills
┌──────────────────────┼──────────────────────────────────────┐
│                 KMind Core Engine                            │
│  MCP Server · Platform Registry · Bootstrap · Compiler        │
│  Query (search/pack) · Evolution · Coverage · Health         │
│  Storage: Markdown (SoT) + SQLite (rebuildable) + Ontology   │
└──────────────────────────────────────────────────────────────┘
```

### 三层数据模型

| 层 | 职责 | 可变性 |
|:---|:---|:---|
| **Raw** | 原始会话、文章、PDF、代码快照 | 不可变事实基准 |
| **Knowledge** | 知识资产页 + 实体/概念 + 双向链接 | 可审核、可演化 |
| **Index** | SQLite FTS + 向量 + 图谱 | `kmind reindex` 可重建 |

分层：`cli` / `mcp-server` / `ui` → `@kmind/core` → Vault。  
详见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

---

## CLI 命令

全局选项：`--vault <path>`、`--json`。

| 命令 | 说明 |
|:---|:---|
| `kmind setup` | 一键：init + skills + MCP；git 仓默认项目 vault |
| `kmind status` | 一眼就绪：vault / MCP 钉死 / daemon / next |
| `kmind init` | 仅初始化 Vault；`--project` 建仓内 vault（进阶） |
| `kmind feature-tree` | `FEATURE_TREE.md` 确保 / 维护 |
| `kmind bootstrap …` | 知识初始化：`wizard`（推荐向导）/ `run --write` / `preview` / `delegate` / `status` / `mark` |
| `kmind llm …` | LLM 配置：`status` / `set` / `test`（密钥只从环境变量读取） |
| `kmind compile` | 将 raw 会话编译为知识资产（仍受 Session 双闸门约束） |
| `kmind search <query>` | 混合检索。默认隐藏废弃、过期、已替代卡；`--include-stale` 看旧卡；`--as-of <iso>` 看当时；精确 id 仍返回并标失效 |
| `kmind pack [query] --id <id>` | Context Pack（主卡+邻域+锚点）。查询选卡与 search 同一时效规则；精确 id 打开失效卡并提示；`--max-chars <n>` 披露预算（超预算自动停止裁剪，返回 `budget`） |
| `kmind suggest-capture <content>` | 写入建议（不落库），含重复与 supersedes；确认后再 `kmind capture` |
| `kmind capture <content>` | 手动捕获（`--related` / `--anchors` / `--incident <ids>` / `--bootstrap-task`） |
| `kmind recall-feedback --useful <bool>` | 记录召回反馈（`--cause missing_content\|wrong_mapping\|retrieval\|not_applied\|schema` / `--project`）；只写 `audit/` |
| `kmind eval run --suite <file>` | 任务级评估（`frozen/current` 两视图 × `full/no_anchors/no_semantics/no_lessons` 消融），详见 [docs/EVAL.md](docs/EVAL.md) |
| `kmind purge-sessions` | 删除 session 编译资产（保留 manual + raw） |
| `kmind expiry …` | 过期卡：`list` / `deprecate` / `supersede` / `refresh` / `deprecate-all` |
| `kmind lint` | 健康检查 |
| `kmind coverage --project <p>` | 覆盖率验收；`complete=false` 禁止宣称完整 |
| `kmind evolution scan\|status\|ack` | 进化队列（coverage+lint；只诊断不自动写） |
| `kmind export` / `kmind import` | 导出 / 导入（`tar.gz` 或 git；merge + 冲突策略） |
| `kmind reindex` | 从 Markdown 重建 SQLite |
| `kmind mcp-serve` | MCP：IDE 用 stdio；`--daemon` 后台 HTTP |
| `kmind ui` | 本地只读知识 UI（`127.0.0.1:7821`） |
| `kmind setup agent <id>` | 平台一键接入：MCP + skills + 协议段 + doctor 自检 |
| `kmind plugin list\|install\|doctor\|uninstall` | 平台接入矩阵（描述符驱动，14 平台） |
| `kmind ingest` | 按平台描述符增量采集会话（watermark） |
| `kmind trace dsh` | 分析 DSH 执行轨迹中 kmind 召回的实际效果 |
| `kmind skills install` | 安装 Agent Skills |
| `kmind schedule …` | 按平台 cron 自动整理 |
| `kmind experience …` | 个人经验库（跨平台全局 vault；语言→行业→卡；候选/日报/审核/Git sync） |
| `kmind hook <event>` | 生命周期 Hook |

---

## MCP 工具

| 工具 | 级别 | 说明 |
|:---|:---|:---|
| `kmind_search` | read | 混合检索。默认隐藏失效卡；`includeStale` / `asOf` 可看旧卡或当时 |
| `kmind_pack` | read | Context Pack。查询选卡与 search 同一时效规则 |
| `kmind_get` | read | 按 id 取单卡 |
| `kmind_related` | read | 图谱关联 |
| `kmind_status` | read | Vault 健康 |
| `kmind_ontology_describe` | read | 本体结构 |
| `kmind_capture_suggest` | read | 写入建议（含 freshness / supersedes；确认后回灌 capture，不自动改卡） |
| `kmind_capture` | write | 手动捕获（质量闸；可选 `bootstrapTask`） |
| `kmind_coverage` | read | 深度 vs 目录验收 |
| `kmind_bootstrap_preview` | read | 初始化计划 `BootstrapPlan` |
| `kmind_bootstrap_status` | read | Dig 进度 |
| `kmind_bootstrap_mark` | write | 标记 DigTask（不 capture） |
| `kmind_bootstrap_delegate` | read | DigPacket / 组列表 |
| `kmind_evolution_queue` | read | 进化待办 |
| `kmind_problem_status` | read | 问题闭环（solves + verifies） |
| `kmind_graph_query` | sensitive | 类 Cypher 图谱查询 |
| `kmind_export` / `kmind_import` | sensitive | 导出 / 导入 |

完整参数与约定：[docs/MCP_TOOLS.md](docs/MCP_TOOLS.md)。

---

## 知识资产类型

| 类型 | 时机 | 示例 |
|:---|:---|:---|
| `problem` | 可跟踪未解问题 | JOIN 路径丢失 → NO_JOIN_PATH |
| `outcome` | 方案落地验证 | 样例 AskTrace 已通过 |
| `problem_solution` | 可执行方案（`links.solves`） | 改投影策略 |
| `best_practice` | 可复用约定 | 异步任务必须超时与重试上限 |
| `architecture_design` | 架构决策 | 事件驱动 vs 请求-响应 |
| `tool_usage` | 工具配置/技巧 | `.cursorrules` 声明测试命令 |
| `pitfall` | 重复踩坑 | Windows 下 MCP 路径解析异常 |
| `code_snippet` | 可复用实现 | 指数退避重试 |
| `process_spec` | 团队流程 | 提交前 lint + typecheck + 单测 |
| `incident` | 一次性事件/故障复盘 | 线上事故时间线 + 根因（可复用教训另建 `pitfall` 等并用 `links.derives_from` 指向事件） |

问题闭环：`solution -[:solves]-> problem`，`outcome -[:verifies]-> problem`；`kmind_problem_status` 看 open / addressed / verified。  
类型注册与覆盖：[ADR-001](docs/adr/001-asset-type-registry.md)。

---

## 数据存储

```
~/.kmind/   或项目 `.kmind-knowledge/`
├── knowledge/           # 知识资产（Markdown，源真相）
│   ├── projects/
│   └── global/
├── raw/                 # 原始会话（不可变；勿 git）
├── ontology/
│   └── ontology.yaml
├── asset-types/         # 类型覆盖（可选 YAML）
├── FEATURE_TREE.md      # 功能/模块盘点树（项目 vault）
├── bootstrap-rules.yaml # 可选 Bootstrap 路径规则
├── index/               # SQLite（可重建；勿 git）
├── audit/               # 本地可观测（勿 git）
│   ├── YYYY-MM-DD.jsonl
│   ├── search-queries/
│   ├── freshness/         # 时效建议与确认结果（勿 git）
│   ├── bootstrap-progress.json
│   └── evolution-queue.json
└── config.yaml
```

每次 `search` / `pack`（CLI、MCP、UI）会在当前 vault 的 `audit/search-queries/` 追加 JSONL。

```bash
kmind export --output backup.tar.gz
kmind import --input backup.tar.gz
```

---

## 本地知识 UI

```bash
pnpm build
kmind ui
# kmind ui --focus k-2026-01-01-001
```

- 绑定 `127.0.0.1`，API 只读  
- **Ego**：阅读 / 延伸 / 健康·覆盖；图谱按需（默认 hop=1）  
- **Global**：全库巡检台  
- `kmind reindex` 回填 `metadata.codeAnchors`

#### 界面示例

**Ego · 阅读**：主栏 Markdown；侧栏 Focus 完整度与代码锚点。

![Ego 阅读模式：Capture质量闸门（明细与挂图双约束）](docs/images/ui-ego-read.jpg)

**Ego · 延伸**：按关系列出 Hop1 邻居，点击换焦点。

![Ego 延伸阅读：KMind 相关卡（Vault / Session / 总览 / 踩坑）](docs/images/ui-ego-extend.jpg)

**Global · 巡检**：全库图谱 + Vault 健康告警。

![Global 巡检：kmind 项目图谱与 Vault health](docs/images/ui-global-health.jpg)

---

## 个人经验库

与项目 `.kmind-knowledge/` **分离**：本机全局一库，按 **语言 → 行业 → 卡片** 组织。

| OS | 默认路径 |
|:---|:---|
| macOS | `~/.kmind` |
| Linux | `$XDG_DATA_HOME/kmind` 或 `~/.local/share/kmind` |
| Windows | `%LOCALAPPDATA%\kmind` |

覆盖：`KMIND_PERSONAL_VAULT` / `KMIND_HOME` / `--vault`。行业内置 `general`，可用 `taxonomy add-industry` 自增。

**可迁移模式飞轮**（跨项目套路，详见 [docs/PATTERN_FLYWHEEL.md](docs/PATTERN_FLYWHEEL.md)）：

1. `mine run` 出 draft（标题/正文须场景化，含「适用场景/适用边界」）
2. `digest --show` 区分可迁移候选 vs 一次性改动
3. `confirm-drafts`：缺场景节则拒升；通过后可按场景 `kmind pack` 召回
4. 做开发计划前 Agent 必须 `kmind_pack`（场景词，非仓库名）→ 套用后 `recall-feedback`

```bash
kmind experience init              # TTY 下交互引导 LLM/embedding/schedule（可逐项跳过）
kmind experience sync init --remote git@github.com:you/kmind-personal.git
# CI：加 --skip-wizard；重跑向导：--force-wizard
kmind experience mine register --repo /path/to/your/project
kmind experience mine run          # git 近30天+未提交；仅向导定义了自动 review 才会升为可检索知识
kmind experience digest --show
kmind experience confirm-drafts    # 可迁移类型缺「适用场景/边界」会 rejected
kmind --personal schedule start --daemon
```

进 Git：`knowledge/`、`taxonomy.yaml`、`ontology/`、`asset-types/`、`config.yaml`、`.gitignore`。  
禁止：`raw/`、`index.db`、`audit/`。

---

## 自动整理 Schedule

按 **每个平台**（描述符 id）配置 5 字段 cron；`kmind schedule start` 轮询到期后执行：

`capture(raw) → compile → lint → reindex`

**不会绕过 Session 双闸门**（默认不把 `raw/sessions/` 升成 knowledge）。

```yaml
# ~/.kmind/config.yaml 或项目 vault config.yaml
platforms:
  cursor:
    enabled: true
    schedule: "0 */6 * * *"
  claude-code:
    enabled: true
    schedule: "0 2 * * *"
schedule:
  enabled: true
  tickSeconds: 30
```

```bash
kmind schedule set cursor --cron "0 */6 * * *"
kmind schedule list
kmind schedule run --platform cursor --force
kmind schedule start --daemon
kmind schedule status
kmind schedule stop
```

状态与日志在 vault `audit/`（`schedule.pid` / `schedule.log` / `schedule-state.json`）。

---

## Monorepo 与平台接入

| 包 | 说明 |
|:---|:---|
| `@kmind/cli` | 命令行入口 |
| `@kmind/core` | 存储 / 本体 / 编译 / 检索 / bootstrap / 健康 / 平台注册表 |
| `@kmind/mcp-server` | MCP Server |
| `@kmind/shared` | 共享类型与 Zod schema |
| `@kmind/freshness-judge` | 时效判定器。无权重时检索只用规则；训练见 `packages/freshness-judge/train` |
| `@kmind/ui` | 本地只读 Web UI |

接入新平台 = 在 `packages/core/src/platforms/builtins/` 加一个描述符 YAML（MCP 注入路径、会话 glob 与 format、verify 命令），无需写代码：

```yaml
id: my-ide
label: My IDE
install:
  kind: config-inject
  mcpConfigPath: "~/.my-ide/mcp.json"
  format: json
  mcpKeyPath: ["mcpServers"]
sessions:
  - glob: "~/.my-ide/sessions/**/*.jsonl"
    format: plain-jsonl
```

用户也可用 `~/.kmind/platforms/<id>.yaml` 覆盖同名描述符。
详见 [docs/PLATFORM_MATRIX.md](docs/PLATFORM_MATRIX.md) 与 [docs/PLATFORM_GUIDE.md](docs/PLATFORM_GUIDE.md)（平台接入指南）。

---

## 开发

```bash
git clone git@git.frontnode.net:di/kmind.git
cd KMind
pnpm install
pnpm build
pnpm test
pnpm typecheck
```

技术栈：TypeScript · Node.js 20+ · pnpm monorepo · SQLite（`node:sqlite`）· MCP SDK · Zod · Vitest  

提交前：`pnpm test && pnpm typecheck`。约定见 [CONTRIBUTING.md](CONTRIBUTING.md)、[AGENTS.md](AGENTS.md)。

---

## 文档索引

| 文档 | 内容 |
|:---|:---|
| [AGENTS.md](AGENTS.md) | Agent / 知识协议 + 编码铁律 |
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | 架构与模块 |
| [DATA_CONTRACTS.md](docs/DATA_CONTRACTS.md) | 数据契约 |
| [EVAL.md](docs/EVAL.md) | 任务级评估（时间切分 + 消融 + 防泄漏红线） |
| [MCP_TOOLS.md](docs/MCP_TOOLS.md) | MCP 工具手册 |
| [TRAINING.md](packages/freshness-judge/train/TRAINING.md) | 从零训练时效判定器（权重不进 git） |
| [PLATFORM_GUIDE.md](docs/PLATFORM_GUIDE.md) | 平台接入指南（描述符） |
| [TEAM_VAULT_ACCEPTANCE.md](docs/TEAM_VAULT_ACCEPTANCE.md) | 团队 vault 验收 |
| [ADR-001](docs/adr/001-asset-type-registry.md) | 资产类型注册 |
| [ADR-002](docs/adr/002-intelligence-flywheel.md) | 智能飞轮 |
| [ADR-003](docs/adr/003-dual-graph-boundary.md) | 双图边界（KMind × Codegraph） |
| [ADR-004](docs/adr/004-knowledge-bootstrap-hybrid.md) | Bootstrap 混合初始化 |

---

## Roadmap

- [x] M1：核心引擎（存储 + 本体 + 图谱 + MCP Server）
- [x] M2：首个平台会话接入（Claude Code）+ 自动捕获 + 分类
- [x] M3：多终端接入（Cursor / Qoder / Codex / Kiro）+ 平台注册表
- [x] M4：导出/导入增强 + Git 集成（联邦另开）
- [x] M5：知识健康可视化 + 图谱 UI（`kmind ui`）
- [x] 智能飞轮：pack / suggest-capture / coverage / evolution（ADR-002）
- [x] 团队项目 Vault + FEATURE_TREE + AGENTS 协议
- [x] Bootstrap MVP + 深度升级：规则 / progress / delegate / 可选 LLM（ADR-004）
- [x] Bootstrap M3 闭环：MCP `bootstrapTask` / evolution 跳转 / `recommendedNext` / init 规则模板
- [x] 飞轮硬化 M6：本地 `recall-stats` / feedback；可选 propose/commit；CLI bootstrap mark DRY
- [x] Coverage / 锚点生存期（ADR-003：`broken_anchor_symbol` + pack `anchorImpact`）
- [x] 知识卡时效：当前视图、`asOf`、写入建议、可热加载判定器
- [x] 判定器从零训练：门槛通过后写入本地 `artifact/`，权重不进 git
- [x] M5 闭环：pack 披露预算 / recall 失败归因（cause → stats → evolution feedback）/ incident 事件经验模型 / `kmind eval run` 评估基准
- [ ] M4b：多实例联邦
