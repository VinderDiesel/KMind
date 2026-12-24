# Architecture

KMind is a local-first **intelligence flywheel** (smart write → structured recall → measurable evolution), not a plain file dump. See [ADR-002](adr/002-intelligence-flywheel.md).

KMind is a local-first knowledge system:

```
CLI / MCP Server / UI HTTP → @kmind/core → Vault
                              ↑
              platform descriptors (platforms/builtins/*.yaml)
```

**Vault root resolution** (`resolveVaultRoot`):

1. Explicit `--vault` / MCP `vaultRoot`
2. Nearest `.kmind-knowledge/config.yaml` walking up from cwd (`kmind init --project`)
3. Fallback **personal vault** via `resolvePersonalVaultRoot()` / `defaultPersonalVaultPath()`:
   - darwin: `~/.kmind`
   - linux: `$XDG_DATA_HOME/kmind` or `~/.local/share/kmind`
   - win32: `%LOCALAPPDATA%\kmind`
   - env: `KMIND_PERSONAL_VAULT` or `KMIND_HOME`
   - compat: if preferred path empty but legacy `~/.kmind/config.yaml` exists, keep legacy

**Personal experience library** (global, not project vault): language → industry → cards under `knowledge/{language}/{industry}/`; `taxonomy.yaml` (built-in industry `general` + user add); candidates/digest under `audit/`; Git slave sync via `kmind experience sync`. CLI/MCP `experience*` force personal vault. UI: `/api/experience/*` (+ POST review).

Project vault git allowlist: `knowledge/`, `ontology/`, `asset-types/`, `config.yaml`, `FEATURE_TREE.md`, `.gitignore`.  
Never commit: `raw/`, `index.db`, `audit/`, `diagnostics/`. Sync rides normal `git pull`/`push`; `.githooks` reindex after merge/checkout and stage knowledge on commit. Asset ids: `k-YYYY-MM-DD-NNN-<4hex>` (author suffix from `KMIND_AUTHOR` / hostname).  
`FEATURE_TREE.md` is ensured on `kmind init --project` (and `kmind feature-tree ensure`) so teams can track module coverage beyond structural `kmind_coverage`.

## Layers

1. **Raw** — immutable session captures (`raw/`)
2. **Knowledge** — compiled Markdown assets (`knowledge/`) — source of truth
3. **Index** — SQLite FTS + vectors + graph (`index.db`) — rebuildable via `kmind reindex`

## Core modules

- `storage` — Vault, `resolveVaultRoot`, Markdown, SQLite, blob
- `ontology` — load / validate / evolve
- `asset-types` — ADR-001 data-driven type registry (builtin ∪ vault deep merge; templates + quality rules)
- `compiler` — capture → classify → **confidence gate** → map → graph → embed → index
  - Session raw below `capture.minConfidence` stays `pending` (`gated`, no asset)
  - Manual / `typeHint` captures bypass the gate
- `query` — fulltext / structured / graph / semantic / hybrid / ego / **context-pack** (`kmind_pack`). Default search/pack hide deprecated, expired, and superseded cards; `includeStale` or an explicit status keeps them; `asOf` is the historical view
  - **M5 披露预算（`query/pack-budget.ts`）**：`enforcePackBudget` 按 `maxChars`（clamp 200–200000，缺省按 detail：4000/12000/48000）对 pack 总字符做固定优先级自动停止裁剪（`anchorImpact → neighborhood → related → alternatives → focus.bodyExcerpt → problemStatus`，focus 永不丢弃），只读不改库，契约只增可选 `budget` 字段（`version` 保持 `'1'`）；主流程与 multi-vault 跨库合并后均受同一预算约束
- `eval` — **M5 任务级评估**：`buildEvalSnapshot` 在临时 vault 快照上做三层消融（`no_anchors` / `no_semantics` / `no_lessons`），`runEvalSuite` 跑 `frozen`（`asOf` 防泄漏）/ `current` 两视图并汇总 `EvalReport`（确定性，不调 LLM/联网，finally 清理临时目录）。CLI：`kmind eval run`。契约见 `docs/EVAL.md`
- `lifecycle` — `expiresAt` / `status` / `supersedes` predicates. `retireExpired` writes `metadata.retiredAt`. Capture suggestions may propose `supersedes` and never rewrite a card
- `@kmind/freshness-judge` — pairwise MLP (`unrelated` / `duplicate` / `supersedes`). Missing or invalid `artifact/weights.json` leaves search on rules. Training lives in `packages/freshness-judge/train` and writes that gitignored artifact only after the held-out gate passes
- `health` — lint rules（含 M5 `incident_without_lesson`：未沉淀 `derives_from` 经验卡的 `incident` 事件，medium，诊断只读）
- `schedule` / **evolution-queue** — cron maintenance + ADR-002 coverage/lint todo queue (`audit/evolution-queue.json`); **organize** (`runProjectOrganize`: proposals → `audit/organize/<date>.json`, optional auto LLM build); cross-vault **daemon registry** (`~/.kmind/schedules.yaml`, `kmind daemon`). M5：`source=feedback` 待办由近 7 天带 `cause` 的 `audit/recall-feedback/` 反馈按 `(project, cause)` 分组生成（仅诊断，不自动 capture）
- `query/multi-vault` — **ADR-006** fused project + personal recall (`search.scope`, RRF weights); `recall.gate` blocks project capture when `block`
- `bootstrap` — **ADR-004** knowledge-init (`select` → `group` → types → plan; optional LLM grouping/planNotes; DigPacket delegate; progress in `audit/`). CLI: `preview|apply-tree|sync-tree|status|mark|delegate`. MCP: `kmind_bootstrap_*`. Never auto-captures bodies. See [ADR-004](adr/004-knowledge-bootstrap-hybrid.md).
- `llm` — **ADR-005** provider abstraction (`ollama|openai|openai-compatible|anthropic|azure-openai`): `resolve` (config + overrides + env key lookup, never persists keys), `client` (endpoint/headers/body per provider, custom OpenAI-format gateways via `baseUrl`, `KMindError(ADAPTER_ERROR)`), `describeLlmConfig` for `kmind llm status`. Bootstrap planning reuses it via `ProviderBootstrapLlm`.
- `knowledge-build` — **ADR-005** end-to-end body writing used only by `kmind bootstrap run --write` / `--dry-run`: bounded evidence `scanner` → JSON `prompts` → Zod `parse` (anchors constrained to evidence) → `digger` → per-card `capture` (same `assessCaptureQuality` gate + one repair) → `pipeline` (progress mark, deterministic hub, report). See [ADR-005](adr/005-cli-llm-knowledge-build.md).
- `observability` — MCP tool audit (`audit/YYYY-MM-DD.jsonl`) + **search/pack query logs** (`audit/search-queries/YYYY-MM-DD.jsonl`, every CLI/MCP/UI recall; not committed)
- `migration` — export / import

## Local UI (`kmind ui`)

- Package `@kmind/ui` (Vite + React + `react-force-graph-3d`) builds static assets.
- CLI serves them on `127.0.0.1:7821` (override with `--port`) plus read-only `/api/*`. The **检索** tab lists `audit/search-queries` and drills into match channels, per-vault candidate counts, and pack assembly (focus / related / facets / budget / nextQueries).
- Graph model: **ego neighborhood** (hop shells, default depth 2, node cap 150) **or vault-wide global graph** (node cap 300, prefer linked nodes). Global graph supports `scope=project|personal|fusion`: fusion folds same id/title+type nodes across both vaults (project wins, `alsoInPersonal`), colors nodes by `vault`, never invents cross-vault edges, and degrades to single-vault when personal is unavailable.
- Health: vault dashboard (rule chips + issue list) + focus-scoped issues; problem nodes weakly highlighted.
- Code anchors: Focus panel lists `metadata.codeAnchors`; nodes with anchors get a cool secondary bloom. Blast radius stays with Codegraph — see [ADR-003](adr/003-dual-graph-boundary.md). Coverage may flag `broken_anchor_path` / `expired_asset` (M1); symbol survival + pack `anchorImpact` are M2.
- No write APIs; capture / compile / export remain CLI or MCP.

### Read-only API

| Method | Path | Purpose |
|:---|:---|:---|
| GET | `/api/status` | Vault counters |
| GET | `/api/health` | Full health report (`issueCount`；可选 `rule` / `severity`) |
| GET | `/api/graph?cap=&project=&type=&scope=` | Vault-wide graph (`scope=project|personal|fusion`; fusion folds duplicate nodes by id / title+type) |
| GET | `/api/assets?limit=` | List recent assets |
| GET | `/api/search?q=` | Hybrid search |
| GET | `/api/search-queries?hours=&limit=&kind=` | Recent search/pack query logs |
| GET | `/api/search-queries/:id` | One query log: hits, match channels, pack assembly |
| GET | `/api/assets/:id` | Asset detail |
| GET | `/api/ego/:id?depth=&cap=&scope=&vault=` | Ego graph (+ health flags on nodes); `vault=personal` opens personal vault, `scope=fusion` merges other-vault hop+1 neighbors (`hints: personal_no_match`) |
| GET | `/api/ego/:id/health` | Issues touching the ego node set |

## Storage notes

- SQLite via Node.js built-in `node:sqlite` (no native addon; offline-friendly).
- Vectors stored as BLOB; query layer uses metadata pre-filter + cosine brute force.
- Config flags `embedding.hnswThreshold` / `quantization` reserved for adaptive HNSW / SQ8.

## M5 闭环：预算收紧 → 反馈归因 → 事件/经验挂图 → 评估基准

1. **披露预算**：`pack` 输出带 `budget`，超预算固定顺序自动停止裁剪（只读）；`budget_truncated:*` hint + `nextQueries` 引导展开。
2. **失败归因**：`recall-feedback --cause` 写 `audit/`；`recall-stats.causeBreakdown` + UI「归因」面板展示；`evolution scan` 生成 `source=feedback` 待办。
3. **事件/经验二元模型**：`incident` 类型 + `Incident` 本体类（老 vault `kmind ontology sync` 幂等补齐）；经验卡用 `links.derives_from` 指向事件（`capture --incident` 语法糖）；`incident_without_lesson` 健康规则提醒事件未沉淀经验。
4. **评估基准**：`kmind eval run` 用固定套件对 `frozen/current` 两视图 × 四档消融输出指标，防泄漏红线 `futureLeakCount=0`。详见 [EVAL.md](EVAL.md)。

## Iron rules

See project `.cursorrules` (R-01–R-08).
