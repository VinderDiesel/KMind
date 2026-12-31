---
name: kmind-code-bridge
description: >-
  Routes between KMind (decisions/pitfalls/business knowledge) and Codegraph
  (code structure). Triggers: 新建表/新模块/写开发计划前查既有决策; 同一错误第二次
  出现查坑; 需求评估 / 功能问答 / 案例分析 / 架构设计 / 排障 / 怎么实现 / 以前怎么定 /
  有没有踩坑 / 最佳实践; 需要调用链、影响面 (blast radius)、符号在哪; 沉淀带代码锚点的
  知识. Query words: scenario/symptom words, not repo or module names. NOT for:
  单行修复、格式化、纯闲聊、本会话已 pack 过同一场景（alreadyRecalled 时复用结果）.
---

# KMind ↔ Codegraph 桥接

两套本地图，**不要混用**（ADR-003：知识真相在 KMind，结构/影响面在 Codegraph；coverage 校验文件+符号存活；`kmind_pack.anchorImpact` 含 callers 摘要与同锚点知识逆查，**不**持久化进资产）：

| 问法 | 用 | 工具 |
|:---|:---|:---|
| 怎么实现 / 谁调用 / 改了会炸哪 / 某符号在哪 | **Codegraph** | `codegraph_explore` |
| 需求评估 / 功能问答 / 案例分析 / 架构设计 / 以前怎么定 / 有没有坑 / 最佳实践 | **KMind** | 优先 `kmind_pack`；广搜用 `kmind_search`（可按 type 多轮） |
| 沉淀决策且涉及代码 | 先回复用户；仅在随后进入知识库整理时才写「本次对话任务已结束。」再提示整理。然后 KMind 判重，可选 Codegraph 取锚点，再 capture | 见下方 |
| 动手改模块/建表前 | **先 KMind** | `kmind_pack` 防团队重复造轮子 |

无 `.codegraph/` 时：结构问题改用 Read/Grep；KMind 照常可用。不要替用户跑 `codegraph init`，可提示一句。

团队仓若有 `.kmind-knowledge/`，MCP/CLI 自动用它（无需改 skill 参数）。

**工具不可用时（三级兜底）**：若 `.kmind-knowledge/run/agent-health.json` 存在且 `ok` 为 false，跳过 MCP 与 CLI，直读 Markdown。否则 MCP 工具缺失 → CLI 等价命令（`kmind pack "<场景词>" --detail brief` / `kmind search` / `kmind capture-suggest` / `kmind capture`）；CLI 也缺失 → 直读 `FEATURE_TREE.md` + `knowledge/` 并明示召回可能不全。同场景重复 pack 回执带 `alreadyRecalled` hint 时复用上次结果；空手回执带 `nextActions`，按其执行而不是回退盲搜。

### KMind 失败时只诊断一次

1. 会话开始若存在 `.kmind-knowledge/run/agent-health.json`：损坏或无法解析视为缺失，允许再诊断一次；`ok` 为 false 时本会话不调用 KMind MCP / CLI，直读 `FEATURE_TREE.md` 与 `knowledge/`，把 `issues[].fix` 告诉用户，然后继续当前需求。
2. 否则按三级兜底召回。MCP / CLI 失败时只诊断一次：CLI 可用则运行 `kmind doctor --agent --platform <当前IDE> --json --write-health`（该命令会先尝试重建空索引）；CLI 不可用则记 `cli_missing`，并在项目库存在时写入上述熔断文件。手写 JSON 必须含 `ok:false`、`diagnosedAt`、`repoRoot`、`issues[].code/message/fix`。
3. `vault_path_required` 时用当前工作区绝对路径补一次 `vaultPath`。仍失败则提示 `kmind setup agent <当前IDE>`。
4. 禁止 clone、build 或安装 KMind。用户修好之前，不得为了查库阻塞当前需求。
5. 用户完成 `issues[].fix` 后，运行 `kmind setup agent <当前IDE>` 或 `kmind doctor --agent --platform <当前IDE> --write-health`；健康时删除熔断文件，恢复正常召回。

## 场景 → 九类资产（召回时充分利用）

KMind 不只服务「写代码前查库」；业务逻辑、项目经验、问题解决都应进入下列场景。**禁止**只捞 `architecture_design` 总览就作答。

| 场景 | 先召回的 type（可多轮 `kmind_search` / `kmind_pack`） | 回答应覆盖 |
|:---|:---|:---|
| **需求评估** | `process_spec`、`architecture_design`、`best_practice`、`pitfall`、相关 `problem` | 边界/红线、已有能力、风险与未解问题 |
| **功能问答** | `tool_usage`、`process_spec`、`code_snippet`、`best_practice` | 怎么用、步骤、可复用片段 |
| **案例分析** | `problem` → `problem_solution` → `outcome`，旁路 `pitfall` | 症状→方案→验证证据；无 outcome 勿宣称已验证 |
| **架构设计** | `architecture_design`、`best_practice`、`pitfall`、`code_snippet` | 既有取舍与锚点；要推翻须 `supersedes` |
| **排障 / 踩坑** | `pitfall`、`problem`、`problem_solution` | 先症状与已知坑，再方案 |
| **落地实现** | 上表相关类型 + Codegraph | 知识结论 + 当前调用链 |

召回顺序建议：

1. `kmind_search`（必要时带 `type`）列候选，避免只命中一张浅总览。  
2. 对焦点卡 `kmind_pack` 取邻域（`related` / `solves` / `verifies`）。  
3. 案例分析必须沿 **problem → solves → verifies(outcome)** 链路说清；缺环就明示缺口。  
4. 回答里点名资产 id 与 type；不要把九类揉成一段无出处的「综合建议」。

## 结构问题（Codegraph）

1. 调用 `codegraph_explore`：`query` 用符号/文件名或短问句；**必须**传 `projectPath`（仓库绝对路径）。
2. 返回的带行号源码视为已 Read，**不要**再对同一文件整页 Read。
3. 需要影响面时，explore 结果里的 blast-radius 已够用；勿为同一问题再开一串 grep。

## 经验 / 业务问题（KMind）

1. 优先 `kmind_pack`（focus + 邻域 + 锚点）；广覆盖或按 type 筛选时用 `kmind_search`。  
2. 命中后需要邻域 → `kmind_related`。  
3. 不要把会话全文当答案；优先引用资产结论，并标 type。  
4. **写代码前**以及上表场景，必须先走本步（纯闲聊除外）。

## 沉淀（双图协作）

在 `kmind-capture` 流程上增加可选锚点：

1. `kmind_pack` / `kmind_search` 判重（同 kmind-capture）。
2. 若决策绑定具体实现：对相关符号跑一次 `codegraph_explore`（有索引才做）。
3. 先完整回复用户。仅当随后进入知识库整理时，才写「本次对话任务已结束。」再提示整理（不影响代码功能，可离开或等待）。没有后续知识库流程时不要写这句。然后 `kmind_capture_suggest` → `kmind_capture`；正文末尾追加 **代码锚点**（勿粘贴大段源码）：

```markdown
## 代码锚点
- `packages/core/src/compiler/pipeline.ts` · `createPipeline` · function
- `packages/cli/src/commands/capture.ts` · `cmdCapture` · function
```

4. 仍必带 `title`、`type`、`project`；叙事规则见 **kmind-capture**。选 type 时对照场景表，禁止默认 `architecture_design`。

## 并行

用户同时问「现在代码怎样 + 以前怎么定 / 需求能不能做」时：可并行 `codegraph_explore` + `kmind_search`（多 type），回答里分「实现」与「决策/业务/坑」块，并引用具体资产类型。
