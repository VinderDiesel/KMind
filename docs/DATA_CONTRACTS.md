# Data Contracts

Canonical Zod schemas live in `packages/shared/src/schemas/`.

## Knowledge asset

- ID pattern: `k-YYYY-MM-DD-NNN`
- Types: snake_case id validated by `KnowledgeTypeIdSchema`; builtins default to `problem` | `outcome` | `problem_solution` | `best_practice` | `architecture_design` | `tool_usage` | `pitfall` | `code_snippet` | `process_spec` | `concept` | `incident`. Capture requires type **enabled** in Asset Type Registry (ADR-001). Disabled types: no new capture; existing cards stay readable.
- 事件/经验二元模型（M5）：`incident`（一次性事件/故障）不写通用教训；经验卡（`pitfall` / `best_practice` / `problem_solution` / `concept`）通过 `links: [{ id: incidentId, relation: 'derives_from' }]` 指向事件（不新增关系枚举）。
- `ontologyClass`: short-term compat field (often PascalCase of `type`); product truth is `type`
- Status: `draft` | `reviewed` | `published` | `deprecated`
- Markdown frontmatter + body via gray-matter
- `related[]`: soft `related_to` edges
- `links[]`: typed edges `{ id, relation }` (`solves` | `verifies` | `results_in` | `part_of` | `supersedes` | …)
- `expiresAt`: optional ISO datetime. Past values are stale in the default search/pack view.
- `metadata.retiredAt`: ISO datetime written when a card is deprecated or superseded. Used by `asOf`.
- Current view hides `deprecated`, past `expiresAt`, and cards targeted by a `supersedes` edge. `includeStale=true` or an explicit `status` filter keeps them. Exact id lookup still returns the card and marks it stale.
- `asOf`: cards with `timestamp <= t` that were not yet superseded, expired, or retired at `t`.
- `metadata.codeAnchors[]`: `{ file, symbol?, kind?, line?, projectPath?, confidence }` — code citations (not full source dumps). Parsed from `## 代码锚点` bullets, `path:L42` citations, or capture `anchors` JSON.

## Bootstrap plan (ADR-004)

- Zod: `BootstrapPlan` / `DigGroup` / `DigTask` / `BootstrapModule` / `BootstrapProgress` / `BootstrapDigPacket` / `BootstrapRuleEntry`
- Config: `bootstrap.llmGrouping` / `llmPlan` (default false), `bootstrap-rules.yaml` overlay
- Progress: `audit/bootstrap-progress.json`; evolution `source=bootstrap`
- Surfaces: CLI `preview|apply-tree|sync-tree|status|mark|delegate`; MCP `kmind_bootstrap_*`
- No knowledge body text in any bootstrap artifact

## Asset types (ADR-001)

- Builtin defs in `@kmind/core`; vault overlays in `vault/asset-types/*.{yaml,yml,json}` (deep merge by id)
- Kernel (cannot disable): `problem`, `problem_solution`, `outcome`
- Fields: `scaffold`, `guidance`, `requiredSections`, whitelist `rules`, optional `classifyPatterns`
- MCP: `kmind_asset_types` — see [docs/adr/001-asset-type-registry.md](adr/001-asset-type-registry.md)

## Ontology

- Version: `MAJOR.MINOR`
- Classes with inheritance (`parent`) including `Problem`, `Outcome`, `Incident`（M5；properties.decision text required）
- Relations: `derives_from`, `supersedes`, `contradicts`, `related_to`, `mentions`, `solves`, `verifies`, `results_in`, `part_of`（`derives_from`：经验卡 → 事件卡）
- Problem resolution: inbound `solves` + `verifies` → `kmind_problem_status` (`open` | `addressed` | `verified`)

## Config

- Vault path, embedding, capture, platforms (schedule keys), healthCheck
- `capture.minConfidence` (default `0.6`): compile hard gate for non-manual raw
- `capture.compileSessions` (default `false`) **and** env `KMIND_COMPILE_SESSIONS=1`: double lock — sessions never become knowledge by accident
- `capture.requireQualityGate` (default `true`): pipeline rejects manual raw that fails `assessCaptureQuality` (明细 + 一卡一事)
- `capture.requireProject` (default `true`): reject missing/`global` project on manual compile/capture
- Titles always `sanitizeTitle` at compile time
- Health rule `session_pollution`: any session-sourced asset is high severity
- `healthCheck.requireCodeAnchors` (default `true`): lint `architecture_design` / `code_snippet` missing anchors
- `freshness.filterStale` (default `true`): search/pack hide stale cards
- `freshness.supersedeScore` (default `0.55`): title overlap that can trigger a supersede suggestion when the new text also hits the fixed conflict words
- `freshness.modelConfidence` (default `0.75`): minimum confidence before a loaded judge fills a silent rule or downranks an older card
- `freshness.modelDir`: optional directory with `weights.json`. Absent or invalid weights keep rules only. Default artifact path is `packages/freshness-judge/artifact/` (gitignored). Training: [packages/freshness-judge/train/TRAINING.md](../packages/freshness-judge/train/TRAINING.md)
- When weights load, the current view may multiply an older card's score by `1 - confidence` if a newer current card is judged `supersedes`. Cards are not deleted. `asOf` does not use the model

## Context Pack（M5 只增可选字段，`version:'1'`）

- `trace?`: `{ mode: id|query|empty, focusMatchedBy?, channels? }` — pack 选焦点与检索通道诊断；不计入 `budget.usedChars`
- `budget?`: `{ maxChars, usedChars, truncated, truncatedSections[], stopReason }`
  - `PackBudgetSectionEnum`: `anchorImpact` | `neighborhood` | `related` | `alternatives` | `focus` | `problemStatus`
  - `PackBudgetStopReasonEnum`: `within_budget` | `budget_exhausted` | `focus_over_budget`
  - 默认 `maxChars`：brief 4000 / standard 12000 / full 48000；合法值 clamp 200–200000
  - hints：`budget_truncated:<section>`、`budget_stop:<reason>`；只读裁剪不改写知识卡
- `nextActions?`（P0-4 空手救援）：`focus=null` 时返回 `PackNextActionSchema[]`，`kind`: `broaden` | `scope_personal` | `feature_tree_gap` | `capture_opportunity`，`detail` 为可直接执行的下一步；预算裁剪不触碰该字段
- `fingerprint?`（P1-5 会话去重）：focus 命中时 `sha256(project|query|focusId|altIds)` 前 16 位；MCP server 层 2h LRU，重复 pack → hint `alreadyRecalled:<fp>` 且清空 `focus.bodyExcerpt`
- `featureTreeDigest?`（P1-7 目录页）：focus 卡出现在 FEATURE_TREE dig 行时附该行（≤500 字符）；FEATURE_TREE 超 2000 行按 `##` 分片到 `feature-tree/<hub-slug>.md`（bootstrap 题单块永不分片），读取经 `loadFeatureTreeText` 合并；capture 带 `bootstrapTask` 成功后自动把对应行翻 `done`（`markFeatureTreeTaskDone`，行内锚点 `[taskId]`）

## Recall feedback / stats（M5 只增可选字段）

- `RecallFeedbackEntrySchema` 追加可选 `cause?: RecallCauseEnum`（`missing_content` | `wrong_mapping` | `retrieval` | `not_applied` | `schema`）与 `project?: string`；仍只写 `audit/recall-feedback/YYYY-MM-DD.jsonl`
- `RecallStatsReportSchema` 追加可选 `causeBreakdown?: Record<string, number>`（仅窗口内存在带 `cause` 反馈时出现）
- `RecallStatsReportSchema` 追加可选 `duplicateQueryRate?`（同窗口重复 `(project,kind,query)` 占比）与 `topEmptyQueries[]`（空手高频词，≤10）；口径见 EVAL.md「估算节省」
- `EvolutionTodoSourceEnum` 加 `'feedback'`；`EvolutionTodoSchema` 追加可选 `cause?: RecallCauseEnum`；近 7 天（168h）带 cause 反馈按 `(project ?? '_global', cause)` 分组生成 todo（诊断 only）
- `EvolutionTodoSourceEnum` 加 `'anchor'`（P1-5）：coverage 的 `broken_anchor_path` / `broken_anchor_symbol` 改由 `source:'anchor'` todo 承接，nextAction 指向修锚点或 retire

## Eval（M5）

- Zod：`EvalSuiteSchema` / `EvalCaseSchema` / `EvalCaseResultSchema` / `EvalSummarySchema` / `EvalReportSchema` / `EVAL_VERSION='1'`
- `EvalAblationEnum`: `full` | `no_anchors` | `no_semantics` | `no_lessons`；`EvalViewEnum`: `frozen` | `current`
- 字段与指标口径见 [EVAL.md](EVAL.md)；`frozen` 视图 `futureLeakCount` 必须为 0
- P1-6 增补：`EvalCaseResultSchema.hasGuidance`（空手带 nextActions 即 true）、`EvalSummarySchema.emptyWithGuidanceRate`、`EvalSuiteSchema.thresholds?`（`focusHitRate` / `maxAvgPackChars` / `emptyWithGuidanceRate`，`kmind eval run` 对 `current|full` 断言，不达标非零退出）；`EvalCaseSchema.expectedFocusIds` 放宽为可空数组（空手救援用例）

## Platform descriptor（P0-1 增补）

- `PlatformConfigFormatEnum` 加 `'toml'`：文本级 `[section]` 追加/删除（保留注释与其它表，零新依赖）；`[mcp_servers.kmind]` 为 codex 键形
- `install.projectMcpConfigPath?`：仓库相对 MCP 配置（如 `.trae/mcp.json`、`.cursor/mcp.json`、`.mcp.json`）；与 `mcpConfigPath` 至少其一（config-inject）；install 传 `repoRoot` 时写项目级，两者都配则都写。项目级条目 pin `--vault <repo>/.kmind-knowledge`，全局条目永不 pin
- `install.clientRoots?`：仅当该平台**所有** MCP 客户端都发 `roots/list` 时才可置 true；此时跳过项目级写入。Cursor Agent Host 不发 roots，故 `cursor` 不标 `clientRoots`
- Cursor 安装额外写入用户级 `~/.cursor/hooks.json` 的 `preToolUse` hook：全局 MCP 调用 `MCP:kmind_*` 时，若缺 `vaultPath` 且非 personal-only，则把当前会话 `workspace_roots` 解析到的 `.kmind-knowledge` 注入参数。全局条目仍禁止 `--vault` pin
- Qoder / Qoder CN 安装写入用户 `settings.json` 的 `PreToolUse` hook，按会话 `cwd` 注入 `vaultPath`（IDE MCP host 不发 roots，cwd 为 `/`）
- Hermes 安装写入 `~/.hermes/plugins/kmind-vault-path`，`tool_request` middleware 按 `resolve_agent_cwd()` 注入 `vaultPath`
- DeepSeek Harness 全局条目改用 profile 内 `./kmind-dsh-mcp/index.mjs`，在 tool execute 里按 `session.header.cwd` 注入 `vaultPath`；doctor 检查 cordis `--vault` pin
- stdio MCP 在客户端未声明 roots 且进程 cwd 向上能找到项目库时，`locateMode=cwd`；声明了 roots 的客户端不走这条兜底
- 台账 `files[].keysWritten` 含 `section:kmind:agent-protocol` 表示该文件为 rules 协议段注入，uninstall 仅剥离标记段（`stripKmindSection`），不做 JSON 解析

## SQLite

See `packages/core/src/storage/migrations/schema.sql`.
Index must be rebuildable from Markdown (`rebuildFromMarkdown`).
