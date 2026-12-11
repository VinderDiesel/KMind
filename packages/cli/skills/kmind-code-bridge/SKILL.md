---
name: kmind-code-bridge
description: >-
  Routes between KMind (decisions/pitfalls/business knowledge) and Codegraph
  (code structure). Use for requirement评估, 功能问答, 案例分析, 架构设计,
  how code works, callers/blast radius, past decisions or 踩坑, or when capturing
  architecture/code knowledge with symbols. Triggers: 需求评估, 功能问答, 案例,
  架构设计, codegraph, 调用链, 影响面, 怎么实现, 以前怎么定, kmind + 代码, 符号锚点.
---

# KMind ↔ Codegraph 桥接

两套本地图，**不要混用**（ADR-003：知识真相在 KMind，结构/影响面在 Codegraph；coverage 校验文件+符号存活；`kmind_pack.anchorImpact` 含 callers 摘要与同锚点知识逆查，**不**持久化进资产）：

| 问法 | 用 | 工具 |
|:---|:---|:---|
| 怎么实现 / 谁调用 / 改了会炸哪 / 某符号在哪 | **Codegraph** | `codegraph_explore` |
| 需求评估 / 功能问答 / 案例分析 / 架构设计 / 以前怎么定 / 有没有坑 / 最佳实践 | **KMind** | 优先 `kmind_pack`；广搜用 `kmind_search`（可按 type 多轮） |
| 沉淀决策且涉及代码 | 先 KMind 判重，可选 Codegraph 取锚点，再 capture | 见下方 |
| 动手改模块/建表前 | **先 KMind** | `kmind_pack` 防团队重复造轮子 |

无 `.codegraph/` 时：结构问题改用 Read/Grep；KMind 照常可用。不要替用户跑 `codegraph init`，可提示一句。

团队仓若有 `.kmind-knowledge/`，MCP/CLI 自动用它（无需改 skill 参数）。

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
3. `kmind_capture_suggest` → 确认 → `kmind_capture`；正文末尾追加 **代码锚点**（勿粘贴大段源码）：

```markdown
## 代码锚点
- `packages/core/src/compiler/pipeline.ts` · `createPipeline` · function
- `packages/cli/src/commands/capture.ts` · `cmdCapture` · function
```

4. 仍必带 `title`、`type`、`project`；叙事规则见 **kmind-capture**。选 type 时对照场景表，禁止默认 `architecture_design`。

## 并行

用户同时问「现在代码怎样 + 以前怎么定 / 需求能不能做」时：可并行 `codegraph_explore` + `kmind_search`（多 type），回答里分「实现」与「决策/业务/坑」块，并引用具体资产类型。
