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

三条主命令，按「先查 → 定案后写 → 验收」循环：

1. `kmind_pack` — 写代码 / 做计划 / 改模块前，用**场景关键词**（不要只用仓库名）召回相关决策、踩坑与模式；返回 focus 摘要、适用条件与关联卡片（`detail=brief|standard|full` 渐进披露）。
2. `kmind_capture` — 决策闭合 / 踩坑 / 可复用实践后沉淀：写清 `## 适用场景` 与 `## 适用边界`，附代码锚点与 `related`/`links`；一次性事件用 `type=incident`，经验卡用 `--incident <事件id>`（`derives_from`）挂到事件；软门禁提示见 hints，不阻断但应补齐。
3. `kmind_coverage` — 判断某个 project/topic 是否已整理完整；`complete=false` 时按 `nextActions` 继续深挖，不要用 search 命中条数自我证明。

可选：`kmind_recall_feedback`（记录召回是否落地，`applied=true` + `changedFiles`；未落地加 `--cause missing_content|wrong_mapping|retrieval|not_applied|schema` 归因）与 `kmind_recall_stats`（看空手率、`appliedRate` 与 `causeBreakdown`）；`kmind eval run` 跑任务级评估（时间切分 frozen/current + 消融对照）。

## 工具不可用时（三级兜底，禁止直接放弃召回）

1. MCP 工具不在列表 → 用等价 CLI（同一 core 路径、同一质量闸门）：
   `kmind pack "<场景词>" --detail brief`、`kmind search`、`kmind capture-suggest`、`kmind capture`。
2. CLI 也不可用 → 直读 `.kmind-knowledge/FEATURE_TREE.md` + `knowledge/` 按 hub 浏览，并明示「未走索引，召回可能不全」。

**去重**：同一会话内对同一场景重复 pack 会收到 `alreadyRecalled` hint——直接复用上次结果，不要重灌。
**空手**：focus=null 时回执带 `nextActions`（放宽词 / personal 库 / 功能树缺口 / capture 机会），按其执行而不是回退盲搜。
