# AGENTS.md — 本仓库规范

（团队在此维护语言、目录、测试命令等项目特有规则。）

<!-- kmind:agent-protocol:start -->
## KMind 团队知识协议（强制）

所有 AI 编码工具必须遵守。定位：**kmind 是本项目的长期记忆与决策台账——冷启动与试错成本的第一止血点。**
一句话价值：一次召回替代几十轮探索；一张坑卡省一段弯路。目标：**写代码前先查团队知识；先回复结果再沉淀；知识跟 git 走。**

### 触发协议（信号 → 动作 → 最低成本）

按下表执行；每条要求都可判定、成本低、有反例：

| 触发信号 | 动作 | 最低成本形态 |
|:---|:---|:---|
| 新建表 / 新增 API / 新模块 / 写开发计划 | `kmind_pack "<场景词，非仓库名>"` | `detail=brief`，一次 |
| 同一错误 / 测试失败第二次出现 | `kmind_pack "<症状词>"`（pitfall/problem） | brief |
| 用户问「以前怎么定 / 有没有坑 / 该不该做」 | `kmind_pack` 或 `kmind_search` 按 type | brief |
| 架构取舍、跨层改动 | `kmind_pack` + 对照 `FEATURE_TREE.md` | standard |
| 多请求 / 并行 I/O / 性能优化类实现 | `kmind_pack`（scope 融合含个人经验模式卡） | brief |
| 决策闭合 / 踩坑修复 / 可复用套路 | 先完整回复用户；仅在随后进入知识库整理时才写「本次对话任务已结束。」再进入整理：`kmind_asset_types` → `kmind_capture_suggest` → `kmind_capture` | 不等人工确认；整理不影响代码功能 |
| 每轮对话结束 | 先交付对话结果。没有后续知识库流程时，不要写「本次对话任务已结束。」；有闭合结论才进入知识库整理，此时才写该句 | 闲聊、格式化、单行修复、纯状态回报不写 |
| 会话无法自动定位项目库 | 先确认 Cursor vault-path hook 已装；仍 unresolved 时 pack / search / capture 传当前项目的 `vaultPath` | 禁止静默落到个人库 |
| **不要调用（负列表）** | 单行修复、格式化、纯闲聊、本会话已 pack 过同场景（见回执 `alreadyRecalled` hint） | 复用上次结果 |

查询词用**触发条件/症状**，不用仓库名或模块名：

- ✅ `"并发 请求 串行 await 优化"`（场景）　❌ `"kmind"`（仓库名）
- ✅ `"sqlite 索引 重建 漏文件"`（症状）　❌ `"storage 模块"`（模块名）
- ✅ `"发布 验收 checklist"`（动作场景）　❌ `"文档"`（泛词）

### 先回复，再整理知识库

1. 先把本轮用户要的结论、改动或答案完整回复给用户。
2. **仅当**随后要进入知识库整理时，才在完整回复之后写：**本次对话任务已结束。** 再提示：**接下来进入知识库整理阶段。这不影响代码和当前功能，你可以离开，也可以等待整理完成。**
3. 若本轮没有后续知识库流程，回复到此结束，**不要**写「本次对话任务已结束。」
4. 然后再执行 `kmind_asset_types` → `kmind_capture_suggest` → `kmind_capture`。整理失败只报告整理结果，不得改写或撤回已经给出的对话结论。
5. 闲聊、格式化、单行修复、纯状态回报：回复结束后直接结束，不进入知识库整理，也不写「本次对话任务已结束。」

### 工具不可用时（三级兜底，禁止直接放弃召回）

1. 若 `.kmind-knowledge/run/agent-health.json` 存在且 `ok` 为 false：跳过 MCP 与 CLI，直读 Markdown。
2. MCP 工具不在列表 → 用等价 CLI（同一 core 路径、同一质量闸门）：
   `kmind pack "<场景词>" --detail brief` / `kmind search` / `kmind capture-suggest` / `kmind capture`
3. CLI 也不可用 → 直读 `.kmind-knowledge/FEATURE_TREE.md` + `knowledge/` 按 hub 浏览，并在回答中明示「未走索引，召回可能不全」。

### KMind 失败时只诊断一次

1. 会话开始若存在 `.kmind-knowledge/run/agent-health.json`：损坏或无法解析视为缺失，允许再诊断一次；`ok` 为 false 时本会话不调用 KMind MCP / CLI，直读 `FEATURE_TREE.md` 与 `knowledge/`，把 `issues[].fix` 告诉用户，然后继续当前需求。
2. 否则按三级兜底召回。MCP / CLI 失败时只诊断一次：CLI 可用则运行 `kmind doctor --agent --platform <当前IDE> --json --write-health`（该命令会先尝试重建空索引）；CLI 不可用则记 `cli_missing`，并在项目库存在时写入上述熔断文件。手写文件必须是完整 JSON，`ok` 为 false，缺字段会被当成缺失并再次诊断：
```json
{"ok":false,"diagnosedAt":"<ISO-8601>","repoRoot":"<仓库绝对路径>","issues":[{"code":"cli_missing","message":"kmind CLI is not available","fix":"按 README「Agent 一句话安装或更新」安装，使 kmind 可执行"}]}
```
3. `vault_path_required` 时用当前工作区绝对路径补一次 `vaultPath`。仍失败则提示 `kmind setup agent <当前IDE>`。
4. 禁止 clone、build 或安装 KMind。用户修好之前，不得为了查库阻塞当前需求。
5. 用户完成 `issues[].fix` 后，运行 `kmind setup agent <当前IDE>` 或 `kmind doctor --agent --platform <当前IDE> --write-health`；健康时删除熔断文件，恢复正常召回。

### 其余强制项

1. **对照功能树** — 打开 `.kmind-knowledge/FEATURE_TREE.md`；缺行先补盘点，capture 后把状态改为 `done` + 资产 id。
2. **查代码结构** — 需要符号 / 调用链 / 影响面时用 Codegraph（`codegraph_explore` + `projectPath`）；无索引再用 Read/Grep。
3. **实现 / 作答** — 复用库内结论并点名资产 id+type；要推翻旧结论须新卡并 `supersedes` 旧 id。
4. **整理某系统** — 必须 `kmind_coverage`；仅 `complete=true`（`claimCompleteAllowed`）才可宣称完成。断锚点/过期卡否决 complete。

### Vault

- 共享根目录：仓库内 `.kmind-knowledge/`（`kmind init --project` 创建）
- 进 git：`knowledge/`、`ontology/`、`asset-types/`、`config.yaml`、`FEATURE_TREE.md`
- 禁止进 git：`raw/`、`index.db`、`run/`、会话、密钥
- 同步：随普通 `git pull` / PR；索引由 hooks 或 `kmind reindex` 重建
- 禁止静默 `git push`

### Capture 红线

- 真实 `project`（禁止缺省 / `global`）
- 禁止默认 `architecture_design`；先 `kmind_asset_types`
- 一卡一事；禁止目录空文
- 架构 / 流程须代码锚点
- Session 永不自动升知识
- search 命中总览 ≠ 知识已完整
- 禁止把 Skills / 工具安装说明写入业务知识库
- `recall.gate=block`：近期无 pack/search 时 capture 直接拒绝——先召回再沉淀

类型与模板细节：Skill `kmind-capture`。结构 vs 经验分流：Skill `kmind-code-bridge`。
<!-- kmind:agent-protocol:end -->

