---
name: kmind-memory
description: >-
  KMind 跨平台共享记忆层（项目长期记忆与决策台账）。Trigger on concrete
  scenarios: 写代码/建表/新增 API/做开发计划前查既有决策与坑; 同一错误或测试
  失败第二次出现; 用户问「以前怎么定 / 有没有踩过坑 / 该不该做 / 最佳实践」;
  需求评估/案例分析/架构设计/性能优化类任务; 定案后沉淀这次结论; 召回是否落地.
  Query words must be scenario/symptom words, not repo names. NOT for: 单行修复、
  格式化、纯闲聊、本会话已 pack 过同一场景（回执 alreadyRecalled 时复用结果）.
---

# KMind 跨平台共享记忆层

同一份本地知识（项目库 + 个人库），任意终端 Agent 通过 MCP 读写；不依赖云端。
定位：**冷启动与试错成本的第一止血点——一次召回替代几十轮探索；一张坑卡省一段弯路。**

三条主命令，按「先查 → 先回复用户；仅在随后进入知识库整理时才声明本次已结束 → 再整理知识库 → 验收」循环：

1. `kmind_pack` — 写代码 / 做计划 / 改模块前，用**场景关键词**（不要只用仓库名）召回相关决策、踩坑与模式；返回 focus 摘要、适用条件与关联卡片（`detail=brief|standard|full` 渐进披露）。
2. `kmind_capture` — 先完整回复用户。仅当随后进入知识库整理时，才写「本次对话任务已结束。」再提示整理（不影响代码功能，可离开或等待）。没有后续知识库流程时不要写这句。然后沉淀：写清 `## 适用场景` 与 `## 适用边界`，附代码锚点与 `related`/`links`；一次性事件用 `type=incident`，经验卡用 `--incident <事件id>`（`derives_from`）挂到事件；软门禁提示见 hints，不阻断但应补齐。
3. `kmind_coverage` — 判断某个 project/topic 是否已整理完整；`complete=false` 时按 `nextActions` 继续深挖，不要用 search 命中条数自我证明。

可选：`kmind_recall_feedback`（记录召回是否落地，`applied=true` + `changedFiles`；未落地加 `--cause missing_content|wrong_mapping|retrieval|not_applied|schema` 归因）与 `kmind_recall_stats`（看空手率、`appliedRate` 与 `causeBreakdown`）；`kmind eval run` 跑任务级评估（时间切分 frozen/current + 消融对照）。

## 工具不可用时（三级兜底，禁止直接放弃召回）

1. 若 `.kmind-knowledge/run/agent-health.json` 存在且 `ok` 为 false：跳过 MCP 与 CLI，直读 Markdown。
2. MCP 工具不在列表 → 用等价 CLI（同一 core 路径、同一质量闸门）：
   `kmind pack "<场景词>" --detail brief`、`kmind search`、`kmind capture-suggest`、`kmind capture`。
3. CLI 也不可用 → 直读 `.kmind-knowledge/FEATURE_TREE.md` + `knowledge/` 按 hub 浏览，并明示「未走索引，召回可能不全」。

### KMind 失败时只诊断一次

1. 会话开始若存在 `.kmind-knowledge/run/agent-health.json`：损坏或无法解析视为缺失，允许再诊断一次；`ok` 为 false 时本会话不调用 KMind MCP / CLI，直读 `FEATURE_TREE.md` 与 `knowledge/`，把 `issues[].fix` 告诉用户，然后继续当前需求。
2. 否则按三级兜底召回。MCP / CLI 失败时只诊断一次：CLI 可用则运行 `kmind doctor --agent --platform <当前IDE> --json --write-health`（该命令会先尝试重建空索引）；CLI 不可用则记 `cli_missing`，并在项目库存在时写入上述熔断文件。手写 JSON 必须含 `ok:false`、`diagnosedAt`、`repoRoot`、`issues[].code/message/fix`。
3. `vault_path_required` 时用当前工作区绝对路径补一次 `vaultPath`。仍失败则提示 `kmind setup agent <当前IDE>`。
4. 禁止 clone、build 或安装 KMind。用户修好之前，不得为了查库阻塞当前需求。
5. 用户完成 `issues[].fix` 后，运行 `kmind setup agent <当前IDE>` 或 `kmind doctor --agent --platform <当前IDE> --write-health`；健康时删除熔断文件，恢复正常召回。

**去重**：同一会话内对同一场景重复 pack 会收到 `alreadyRecalled` hint——直接复用上次结果，不要重灌。
**空手**：focus=null 时回执带 `nextActions`（放宽词 / personal 库 / 功能树缺口 / capture 机会），按其执行而不是回退盲搜。
