# Architecture

KMind is a local-first **intelligence flywheel** (smart write → structured recall → measurable evolution), not a plain file dump. See [ADR-002](adr/002-intelligence-flywheel.md).

KMind is a local-first knowledge system:

```
CLI / MCP Server / UI HTTP → @kmind/core → Vault
                              ↑
                         adapters (interface only)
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
  - Adapter raw below `capture.minConfidence` stays `pending` (`gated`, no asset)
  - Manual / `typeHint` captures bypass the gate
- `query` — fulltext / structured / graph / semantic / hybrid / ego / **context-pack** (`kmind_pack`). Default search/pack hide deprecated, expired, and superseded cards; `includeStale` or an explicit status keeps them; `asOf` is the historical view
- `lifecycle` — `expiresAt` / `status` / `supersedes` predicates. `retireExpired` writes `metadata.retiredAt`. Capture suggestions may propose `supersedes` and never rewrite a card
- `@kmind/freshness-judge` — pairwise MLP (`unrelated` / `duplicate` / `supersedes`). Missing or invalid `artifact/weights.json` leaves search on rules. Training lives in `packages/freshness-judge/train` and writes that gitignored artifact only after the held-out gate passes
- `health` — lint rules
- `schedule` / **evolution-queue** — cron maintenance + ADR-002 coverage/lint todo queue (`audit/evolution-queue.json`)
- `bootstrap` — **ADR-004** knowledge-init (`select` → `group` → types → plan; optional LLM grouping/planNotes; DigPacket delegate; progress in `audit/`). CLI: `preview|apply-tree|sync-tree|status|mark|delegate`. MCP: `kmind_bootstrap_*`. Never auto-captures bodies. See [ADR-004](adr/004-knowledge-bootstrap-hybrid.md).
- `llm` — **ADR-005** provider abstraction (`ollama|openai|openai-compatible|anthropic|azure-openai`): `resolve` (config + overrides + env key lookup, never persists keys), `client` (endpoint/headers/body per provider, custom OpenAI-format gateways via `baseUrl`, `KMindError(ADAPTER_ERROR)`), `describeLlmConfig` for `kmind llm status`. Bootstrap planning reuses it via `ProviderBootstrapLlm`.
- `knowledge-build` — **ADR-005** end-to-end body writing used only by `kmind bootstrap run --write` / `--dry-run`: bounded evidence `scanner` → JSON `prompts` → Zod `parse` (anchors constrained to evidence) → `digger` → per-card `capture` (same `assessCaptureQuality` gate + one repair) → `pipeline` (progress mark, deterministic hub, report). See [ADR-005](adr/005-cli-llm-knowledge-build.md).
- `observability` — MCP tool audit (`audit/YYYY-MM-DD.jsonl`) + **search/pack query logs** (`audit/search-queries/YYYY-MM-DD.jsonl`, every CLI/MCP/UI recall; not committed)
- `migration` — export / import

## Local UI (`kmind ui`)

- Package `@kmind/ui` (Vite + React + `react-force-graph-3d`) builds static assets.
- CLI serves them on `127.0.0.1:7821` (override with `--port`) plus read-only `/api/*`.
- Graph model: **ego neighborhood** (hop shells, default depth 2, node cap 150) **or vault-wide global graph** (node cap 300, prefer linked nodes).
- Health: vault dashboard (rule chips + issue list) + focus-scoped issues; problem nodes weakly highlighted.
- Code anchors: Focus panel lists `metadata.codeAnchors`; nodes with anchors get a cool secondary bloom. Blast radius stays with Codegraph — see [ADR-003](adr/003-dual-graph-boundary.md). Coverage may flag `broken_anchor_path` / `expired_asset` (M1); symbol survival + pack `anchorImpact` are M2.
- No write APIs; capture / compile / export remain CLI or MCP.

### Read-only API

| Method | Path | Purpose |
|:---|:---|:---|
| GET | `/api/status` | Vault counters |
| GET | `/api/health` | Full health report (`issueCount`；可选 `rule` / `severity`) |
| GET | `/api/graph?cap=&project=&type=` | Vault-wide graph |
| GET | `/api/assets?limit=` | List recent assets |
| GET | `/api/search?q=` | Hybrid search |
| GET | `/api/assets/:id` | Asset detail |
| GET | `/api/ego/:id?depth=&cap=` | Ego graph (+ health flags on nodes) |
| GET | `/api/ego/:id/health` | Issues touching the ego node set |

## Storage notes

- SQLite via Node.js built-in `node:sqlite` (no native addon; offline-friendly).
- Vectors stored as BLOB; query layer uses metadata pre-filter + cosine brute force.
- Config flags `embedding.hnswThreshold` / `quantization` reserved for adaptive HNSW / SQ8.

## Iron rules

See project `.cursorrules` (R-01–R-08).
