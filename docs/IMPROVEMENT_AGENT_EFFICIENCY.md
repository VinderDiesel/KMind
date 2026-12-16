# 改进方案：让任意 Agent 在需要时用好 kmind（省 token · 省轮次 · 不降效果）

- 状态：草案（待确认后 capture 定案）
- 定位主张：**kmind = 项目长期记忆与决策台账，是 Agent 冷启动与试错成本的第一止血点。**
  一切设计围绕「Agent 一跳可用」：装得上、找得到、召得回、空手也有指引。
- 召回依据：`k-2026-12-15-003-ce5a`（process_spec · pack 分层渐进披露 detail 三档 + nextQueries）；
  实测回执含 `Some anchor symbols not found in Codegraph` hint（锚点存活缺口实证）。

---

## 1. 现状差距（带锚点）

| # | 差距 | 证据 |
|:--|:-----|:-----|
| G1 | **主流编码 Agent 不在安装矩阵**：plugin builtins 只有 openclaw / hermes / deepseek-harness / magpie / multica / orca（`packages/core/src/platforms/builtins/*.yaml`），**无 trae / cursor / qoder / claude-code / codex / kiro**；而 TS adapters（`packages/adapters/{claude-code,codex,cursor,kiro,qoder}`）只覆盖会话 ingest + MCP 配置模板，两套机制并行、互不引用 | [PLATFORM_MATRIX.md](./PLATFORM_MATRIX.md) vs `packages/adapters/` |
| G2 | **MCP 断连时无兜底**：三个 Skill 与 AGENTS 注入段只写 `kmind_*` MCP 工具名；本会话即实例（kmind MCP 未接入，只能人工读 docs 代替 pack） | `skills/*/SKILL.md`、`templates/project-context/AGENTS.kmind-section.md` |
| G3 | **触发描述过泛，Agent 会稀释执行**：「每个开发任务强制」无差别要求 → 长上下文里被当成背景噪音；Skill description 中英混排、缺「何时不用」负列表 | AGENTS.kmind-section.md L6-13 |
| G4 | **空手 pack 教 Agent「kmind 没用」**：focus=null 时若无 nextActions，Agent 学到的是回退 grep 并放弃知识层 | MCP_TOOLS.md `kmind_pack`（brief 有 nextQueries，empty 场景未定义） |
| G5 | **价值不可度量**：eval 有 focusHit/empty/avgChars，但没有「字符预算达标率」「空手有指引率」回归门禁；recall_stats 无「pack 命中会话 vs 未命中会话的探索轮次对比」 | [EVAL.md](./EVAL.md)、MCP_TOOLS.md `kmind_recall_stats` |
| G6 | **锚点会腐化**：pack 已回 stale-symbol hint，但无修复队列承接 | 本次 CLI 回执 hint |

---

## 2. 改进项

### P0-1 统一平台接入注册表，补齐 trae / cursor / qoder / claude-code / codex / kiro

**问题**：G1。装不上 = 一切免谈。

**方案**：
- 平台描述符 YAML 成为唯一事实源；`packages/adapters/*` 的 `getMcpConfig()` 改为读取同名 descriptor，删除双轨。
- 新增 builtins（形态 A，config-inject）：
  - `trae.yaml` → 项目级 `.trae/mcp.json`（键 `mcpServers.kmind`）；Trae CN 全局路径可由用户 yaml 覆盖。
  - `cursor.yaml` → `~/.cursor/mcp.json`。
  - `qoder.yaml` → `~/.qoder/mcp.json`（与现 adapter 一致）。
  - `claude-code.yaml` → 项目级 `.mcp.json`。
  - `codex.yaml` → `~/.codex/config.toml`（`[mcp_servers.kmind]`）。
  - `kiro.yaml` → `~/.kiro/settings/mcp.json`。
- 新增聚合命令 `kmind setup agent [--all] [--dry-run]`：一条命令完成 MCP 注入 + `kmind-*` skills 复制 + AGENTS/CLAUDE/copilot rules 段注入 + 自动 `plugin doctor` 验收；全部走 `~/.kmind/plugins.json` 台账，可精确卸载。
- `kmind plugin doctor <id>` 增加一项：**round-trip 自检**（spawn `kmind mcp-serve` → 列 tools → 调一次 `kmind_status`），证明「Agent 侧真的能调通」而不只是「配置文件里有键」。

**涉及**：`packages/core/src/platforms/`、`packages/cli/src/commands/plugin.ts`（新增 `setup`）、`packages/adapters/*/src/index.ts`、`docs/PLATFORM_MATRIX.md`。

**验收**：6 个新平台在干净环境 `setup agent <id>` 后，对应 Agent 会话内 `kmind_status` 返回成功；`uninstall` 后台账外零残留。

### P0-2 三级调用兜底：MCP → CLI → 仓内文件

**问题**：G2。MCP 接入因平台/权限/网络随时不可用，兜底保证「需要时正常用」。

**方案**：
- 三个 Skill 与 `AGENTS.kmind-section.md` 各加一节「工具不可用时」：
  1. MCP 工具不在列表 → 用等价 CLI：`kmind pack "<场景词>" --detail brief`、`kmind search`、`kmind capture-suggest`、`kmind capture`（同一 core 路径，闸门一致）；
  2. CLI 也不可用 → 直读 `.kmind-knowledge/FEATURE_TREE.md` + `knowledge/` 下按 hub 浏览，并明示「未走索引，召回可能不全」。
- `kmind_status` 回执增加 `channels: { mcp, cli, rawFiles }` 自检字段，Agent 一跳即知该走哪级。

**涉及**：`skills/kmind-memory/SKILL.md`、`skills/kmind-code-bridge/SKILL.md`、`skills/kmind-capture/SKILL.md`、`templates/project-context/AGENTS.kmind-section.md`、`packages/core/src/status`。

**验收**：在无 MCP 的 Agent 会话中，仅凭 Skill/AGENTS 注入内容即可完成一次 pack + 一次 capture_suggest（CLI 路径）。

### P0-3 触发协议重写：具体信号 → 动作 → 最低成本（含负列表）

**问题**：G3。让 Agent「重视」的前提是每条要求**可判定、成本低、有反例**。

**方案**：把 AGENTS 注入段第 1 条改写为触发表（同步进 Skill description）：

| 触发信号（具体、可判定） | 动作 | 最低成本形态 |
|:---|:---|:---|
| 新建表 / 新增 API / 新模块 / 写开发计划 | `kmind_pack "<场景词，非仓库名>"` | `detail=brief`，一次 |
| 同一错误 / 测试失败第二次出现 | `kmind_pack "<症状词>"`（pitfall/problem） | brief |
| 用户问「以前怎么定 / 有没有坑 / 该不该做」 | `kmind_pack` 或 `kmind_search` 按 type | brief |
| 架构取舍、跨层改动 | `kmind_pack` + FEATURE_TREE 对照 | standard |
| 决策闭合 / 踩坑修复 / 可复用套路 | `capture_suggest` → 确认 → `capture` | 现有流程 |
| **负列表（不要调用）** | 单行修复、格式化、纯闲聊、已在本会话内 pack 过同一场景 | 复用上次结果（见 P1-5） |

- 查询词规范给 3 个正反例（触发条件/症状作查询词，而非模块名）。
- 保留 `recall.gate=block` 作为硬约束兜底：capture 前无近期召回直接拒绝——「强制」从口号变成机器闸。

**涉及**：`templates/project-context/AGENTS.kmind-section.md`、`CLAUDE.kmind-section.md`、`copilot.kmind-section.md`、根 `AGENTS.md`、三个 Skill 的 frontmatter description。

**验收**：触发表每一行可写成 eval case（query → expectedFocusIds）；负列表行有对应「不应触发」的单测（skill 文档评审项）。

### P0-4 空手救援：focus=null 必回 nextActions

**问题**：G4。空手是 Agent 弃用 kmind 的第一原因。

**方案**：`buildContextPack` 在 focus=null 时返回结构化 `nextActions`：
1. 放宽建议：去掉 type 过滤 / 换场景词示例（从查询词分词生成）；
2. `scope=personal` 提示（项目库无货但个人模式库可能有）；
3. FEATURE_TREE 对照：给出最接近的 hub 行（若有），标记「此主题知识缺失」；
4. **新知识机会**：提示「本次若得出结论，值得 capture」（把空手转成飞轮入口）。

**涉及**：`packages/core/src/query/context-pack.ts`、`packages/shared` Pack 契约（新增 `nextActions?`，版本化）。

**验收**：eval 空手用例 100% 带非空 nextActions；`recall_stats` 新增 `emptyWithGuidanceRate`。

### P1-5 一跳质量与去重（省每次请求的字符 + 省重复请求）

- **packFingerprint 会话去重**：pack 回执带 `fingerprint = hash(project+query+visibleIds)`；同会话重复 pack 同指纹 → 回执 `alreadyRecalled: true` + 上次 id 列表，不再重灌正文。Skill 触发表负列表引用此字段。
- **summary 密度门禁**：lint 新增规则——brief `summary` 超长（>300 字）或无结论句 → 进 evolution queue；保证 `detail=brief` 真的能替代一轮 `full`。
- **锚点存活修复队列**：pack 已回 stale-symbol hint（实测存在）→ 同步写入 `kmind_evolution_queue`（`source=anchor`，todo 带卡 id + 锚点），coverage 的 `broken_anchor_path` 与 lint 承接，形成「发现 → 待办 → 修复」闭环。

**涉及**：`packages/core/src/query/context-pack.ts`、`packages/core/src/lint/*`、`packages/core/src/evolution/*`。

### P1-6 价值度量与回归门禁（让「被重视」有数据支撑）

- eval 套件新增断言维度：`avgPackChars ≤ budget`（brief 4000）、`emptyWithGuidanceRate = 1`；CI 跑 `kmind eval run` 做阈值回归（futureLeak=0 已有）。
- `kmind recall-stats --report`：输出 emptyRate / appliedRate / causeBreakdown 之外，增加**估算节省**——用 session ingest 数据对比「pack 命中后直接实现的会话」与「无召回纯探索会话」的工具调用轮次与累计输出字符差，给出区间估计（明示是估算，不夸大）。
- 定位话术同步：README / AGENTS 首段用一句 Agent 价值主张（「一次召回替代几十轮探索；一张坑卡省一段弯路」），替代功能罗列。

**涉及**：`packages/core/src/eval/*`、`packages/cli/src/commands/eval.ts`、`packages/core/src/query/recall-stats`、`README.md`。

### P1-7 FEATURE_TREE = Agent 目录页

- capture 成功后自动重生成受影响 hub 分支（现为手动/半自动）；
- 尺寸门禁：超过 ~2k 行自动按 hub 分片，主文件只留一级索引；
- pack 回执在 project 有树时附 `featureTreeDigest`（≤500 字的当前主题分支摘要）。

**涉及**：`packages/core/src/feature-tree/*`、`context-pack.ts`。

### P2-8 个人经验飞轮接入触发表

- P0-3 触发表加一行：多请求 / 并行 I/O / 性能优化 / 写开发计划 → `kmind_pack(scope 融合，含 personal)`（AGENTS.md 已有要求，补 eval case 使其可验收）；
- `recall_feedback cause=missing_content` 且同 cause 周内 ≥3 次 → 自动产 `kmind_experience_candidate`（现只进 evolution queue），把「漏召回」直接转成候选模式卡草稿。

---

## 3. 实施顺序与依赖

```
P0-1 接入 ──┐
P0-2 兜底 ──┼──> P0-3 触发协议 ──> P0-4 空手救援   （先保证「用得上」，再谈「被重视」）
            │
            └──> P1-5 质量/去重 ──> P1-6 度量门禁 ──> P1-7 目录页 ──> P2-8 飞轮
```

- P0-1 / P0-2 可并行，是其余项的前置（Agent 调不通时改协议无意义）。
- P0-4 依赖 Pack 契约加 `nextActions` 字段（Zod 版本化，走 DATA_CONTRACTS 流程）。
- P1-6 的「估算节省」依赖 session ingest 已接通的平台（G1 修复后覆盖面才够）。

## 4. 风险与对策

| 风险 | 对策 |
|:--|:--|
| 触发表太细 → 漏召回 | 保留「拿不准就一次 brief pack」兜底行；brief 成本 <500 字，远低于一轮误探索 |
| 平台配置路径随版本漂移 | 用户 `~/.kmind/platforms/<id>.yaml` 覆盖机制（已有），doctor 报实际落盘路径 |
| CLI 兜底绕过 MCP 确认层 | CLI 与 MCP 走同一 core 闸门（capture 质量闸、recall.gate 一致）；write 类命令 CLI 侧同样需确认参数 |
| 「估算节省」被质疑夸大 | 只报区间 + 口径文档化（EVAL.md 追加一节），不进对外宣传硬数字 |

## 5. 每阶段验收清单

- [ ] P0-1：6 平台 `setup agent` + doctor round-trip 全绿；PLATFORM_MATRIX 更新
- [ ] P0-2：无 MCP 会话完成 pack + capture_suggest（演示录屏/日志）
- [ ] P0-3：触发表落进 3 个模板 + 3 个 Skill description；每行有 eval case
- [ ] P0-4：空手用例 100% nextActions；契约版本 +1
- [ ] P1-5：同场景二次 pack 返回 alreadyRecalled；stale 锚点进队列
- [ ] P1-6：CI eval 门禁生效；`recall-stats --report` 可出
- [ ] P1-7：树自动重生成 + 分片 + digest
