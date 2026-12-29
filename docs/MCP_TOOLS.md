# MCP Tools

Effect levels: `read` | `write` | `sensitive`

Vault locate: MCP does not pin a vault. Session workspace roots open the project `.kmind-knowledge` and always fuse `~/.kmind` for default search. If the session cannot locate a project vault, `kmind_pack` / `kmind_search` / `kmind_get` / `kmind_related` / `kmind_coverage` / `kmind_status` and capture tools require absolute `vaultPath` (project root or `.kmind-knowledge`) and reject a missing path instead of using the personal vault. An explicit `vaultPath` wins. `kmind_vaults` returns `projectVault`, `personalVault`, `writeVault`, and `locateMode` (`roots` / `explicit` / `pin` / `unresolved`).

| Tool | Effect | Description |
|:---|:---|:---|
| `kmind_search` | read | Hybrid search; pass `k-YYYY-MM-DD-NNN` or `k-YYYY-MM-DD-NNN-<4hex>` for exact id lookup; manual captures ranked above session dumps. Default view hides deprecated, expired, and superseded cards. `includeStale=true` keeps them. `asOf` is an ISO datetime historical view and does not downrank. Exact id still returns a stale card with `stale: true`. Loaded judge weights may downrank an older current card; they never drop it. **`scope`**: `all` (default) fuses project + personal vaults; `project` / `personal` limit to one vault. Results include `vault` when fused |
| `kmind_pack` | read | **ADR-002 Context Pack:** focus + ego + anchors + `anchorImpact` (callers + co-cites, ADR-003) + problem status (structured recall for Agents; not LLM answers). Prefer over raw search when answering from vault. Query resolution uses the same freshness filter as search. Exact id of a stale card is returned with a hint. Same **`scope`** as search; focus may be `vault: personal` experience briefs (**ADR-006**). **`detail`**: `brief`（focus 带 `summary`/`applicability` 与 `citesStale`，省略 body 与 neighborhood，回 `nextQueries` 展开命令）/ `standard`（默认）/ `full`（正文上限 8000，related 卡带 summary）；非法值回落 `standard` 并回 hint。**`maxChars`**（M5，总字符预算）：合法正数 → `clamp(200, 200000)`；非法值回落 `detail` 默认（brief 4000 / standard 12000 / full 48000）并回 hint。返回 `budget`：`{ maxChars, usedChars, truncated, truncatedSections[], stopReason }`（`within_budget` / `budget_exhausted` / `focus_over_budget`）；超预算按 `anchorImpact → neighborhood → related → alternatives → focus.bodyExcerpt → problemStatus` 固定顺序裁剪，focus 永不丢弃；hints 追加 `budget_truncated:<section>` 与 `budget_stop:<reason>`；裁到 related/neighborhood/anchorImpact 时 `nextQueries` 给出 `--max-chars` / `--detail full` 展开建议。**空手救援（P0-4）**：`focus=null` 时返回结构化 `nextActions[]`（`kind`: `broaden` 换更宽场景词 / `scope_personal` 试个人经验库 / `feature_tree_gap` 功能树有行但无卡 / `capture_opportunity` 本次结论值得沉淀），永不返回裸空手 |
| `kmind_get` | read | Fetch one asset by exact id (prefer over search when id is known) |
| `kmind_related` | read | Related assets by graph |
| `kmind_problem_status` | read | Problem resolution: `open` / `addressed` / `verified` via `solves` + `verifies` |
| `kmind_coverage` | read | **Depth vs catalog:** `complete` + issues/nextActions for a `project` (+ optional `topic`/`hubId`). Also `broken_anchor_path` / `expired_asset`, plus `protocolViolation` + `recentRecall` (24h; warn only for session pollution / no recall). Includes `type_mono` / `type_homogeneous` / `bootstrap_done_without_hub`, `metrics`, and **`quality`**（覆盖率·内容·种类，以及 **answerability / usefulness**）。FEATURE_TREE 存在时，空验收题、关键 `todo`、可迁移卡缺场景/边界、重复明细、案例断链会使 `complete=false`。Required before claiming「知识已完整」; search hits alone ≠ complete. CLI alias: `kmind quality`；只读盘点：`kmind inventory --project` |
| `kmind_bootstrap_preview` | read | **ADR-004 init plan:** select→group→types (+ optional LLM). `BootstrapPlan`. Optional `repoPath`. Not complete. |
| `kmind_bootstrap_status` | read | Bootstrap dig progress (`audit/bootstrap-progress.json`) |
| `kmind_bootstrap_mark` | write | Mark DigTask `todo\|capturing\|done` (optional `assetId`); no capture |
| `kmind_bootstrap_delegate` | read | DigPacket for one `groupLabel`, or list groups with `recommendedNext` + `stats`; host-agent dig checklist |
| `kmind_status` | read | Vault health stats |
| `kmind_recall_stats` | read | **ADR-002 M6** local recall stats from `audit/search-queries` (`emptyRate`, pack vs search, `topFocusIds`, optional `personalHitRate`, `feedbackCount`, `appliedRate`, `unappliedFocusIds`, **`causeBreakdown`** = 窗口内带 `cause` 反馈的计数分布；无 cause 反馈时字段缺省). Optional `project` / `windowHours` (1–168) |
| `kmind_recall_feedback` | write | Local usefulness feedback → `audit/recall-feedback` JSONL only (never mutates knowledge); optional `applied` / `changedFiles` / `changedDecision` track whether recall landed; M5 optional **`cause`**（`missing_content` / `wrong_mapping` / `retrieval` / `not_applied` / `schema`，非法 → `{ error:'invalid_args' }`）与 **`project`** 用于失败归因分诊；**P2-8 飞轮**：`cause=missing_content` + `project` 且 7 天内同项目 ≥3 次时，按 ISO 周自动生成 1 条个人经验候选草稿（回执 `recallGap:{created?,missingCount}`；含高频未命中查询与待补「适用场景/边界」，同周不重复，人审后才可晋升） |
| `kmind_ontology_describe` | read | Ontology class/relation info |
| `kmind_asset_types` | read | ADR-001 asset type registry: scaffold / guidance / requiredSections / rules (enabled by default; `includeDisabled` / `id`) |
| `kmind_evolution_queue` | read | **ADR-002 evolution todos:** coverage + lint queue (`refresh` to rescan). Diagnosis only — never auto-captures. M5：`source=feedback` 待办来自近 7 天带 `cause` 的 recall feedback（按 `(project, cause)` 分组，todo 带 `cause`/`project` 与固定 `nextAction`，ack 后保持状态）。`source=content` 覆盖验收缺口、契约、案例断链、重复明细与未 applied 召回；传 `packetId` 返回只读改写包（禁止自动改正文）。CLI：`kmind evolution packet <id>` |
| `kmind_capture_suggest` | read | **ADR-002 smart write:** duplicates / freshness (`supersedes`, no auto write) / type retype / hub / links / anchors / quality; `proposedCapture` includes registry `guidance`/`scaffold`. Do not default `architecture_design`. When the conclusion is closed, merge `apply` into capture immediately. Does not write |
| `kmind_capture_propose` | write | Stage `CaptureProposal` under `audit/proposals` (no knowledge write). Optional when `capture.twoPhase=true` |
| `kmind_capture_commit` | write | Commit staged proposal by `proposalId` (same capture path; second commit fails) |
| `kmind_capture` | write | Capture a closed conclusion without waiting for confirmation. `project=personal` writes the personal vault; other projects write the located project vault. Success includes `writeVault`. Capture confirmed knowledge (prefer `kmind_capture_suggest` first; pass `title` + `type` + optional `anchors` / `related` / `links` / `incidentIds` / `bootstrapTask` / `appliesTo` / `versionRange` / `excluded` / `applicability`). **`incidentIds`**（M5）：每个 id 须为 `k-YYYY-MM-DD-NNN`（非法 → `{ captured:false, error:'invalid_args', suggestion:'incident ids must be k-YYYY-MM-DD-NNN' }`），合并为 `links: [{ id, relation:'derives_from' }]`（按 `id+relation` 去重）把经验卡挂到事件。 **Type** must be enabled in registry. **`recall.gate=block`**: rejects with `RECALL_GATE` when no recent pack/search for the project — run `kmind_pack` first. **Quality gate**（含可迁移卡的场景/边界/可核对验证、同项目重复与 `solves` 链接）failure also returns `suggestions`. Success returns `coverage` + `claimCompleteAllowed`; optional `bootstrapMarked` when DigTask mark succeeds。`applicability` 写入 `metadata.applicability`（软门禁；存在时不再出「缺适用边界」hint） |
| `kmind_retire_expired` | write | Retire expired cards: `list` / `deprecate` / `supersede` / `refresh` / `deprecate-all` (prefer `dryRun`). Closes `expired_asset` coverage gaps |
| `kmind_graph_query` | sensitive | Cypher-like graph query |
| `kmind_export` | sensitive | Export vault (`tar.gz` / `git`；可选 project/type；`initGit`) |
| `kmind_import` | sensitive | Import vault（`merge` + `conflict`: skip/overwrite/rename） |
| `kmind_experience_taxonomy` | write | 个人经验词表：`list` / `add-language` / `add-industry`（内置 `general`，可自增） |
| `kmind_experience_candidate` | write | 候选经验：`create` / `list`（只写 `audit/`，不进 knowledge） |
| `kmind_experience_review` | write | 审核：`approve` / `reject` / `merge` / `delete-candidate` / `delete-asset` |
| `kmind_experience_digest` | read | 生成/查看每日经验日报 |
| `kmind_experience_sync` | sensitive | 个人库 Git 从库：`init` / `push` / `pull` / `status` / `retry` / `history` |
| `kmind_experience_capture` | write | 直接写入个人经验树（`project=personal` + language/industry） |
| `kmind_experience_mine` | write | 注册/扫描本地 git 仓（提交历史+未提交）→ draft 经验卡（场景化标题/适用场景·边界） |
| `kmind_experience_confirm_drafts` | write | 批量确认 draft→reviewed；可迁移类型缺「适用场景/适用边界」则 rejected；可选 push 个人经验 Git |

Write/sensitive tools require confirmation or `autoApprove` whitelist (M2).

**System ingest hygiene:** 「整理某系统」— `kmind_bootstrap_preview` → per group `kmind_bootstrap_delegate` → dig → `capture_suggest`→`capture` (optional `bootstrapTask` / `kmind_bootstrap_mark`) → hub → `kmind_coverage`. Bootstrap/DigPacket ≠ complete. Optional: `kmind bootstrap apply-tree|sync-tree|status|mark`. Do not claim complete under `type_mono`.

**Capture hygiene:** default `capture.compileSessions=false` — platform session JSONL stays in `raw/` and is not promoted to knowledge unless you opt in. Same raw path updates the same asset id (no churn). Use CLI `kmind purge-sessions` to drop noisy session-derived assets after a polluted compile.

**Lint:** `kmind lint` includes `coverage_*` rules (shallow children, duplicate overviews, empty hubs).
