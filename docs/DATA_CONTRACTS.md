# Data Contracts

Canonical Zod schemas live in `packages/shared/src/schemas/`.

## Knowledge asset

- ID pattern: `k-YYYY-MM-DD-NNN`
- Types: snake_case id validated by `KnowledgeTypeIdSchema`; builtins default to `problem` | `outcome` | `problem_solution` | `best_practice` | `architecture_design` | `tool_usage` | `pitfall` | `code_snippet` | `process_spec`. Capture requires type **enabled** in Asset Type Registry (ADR-001). Disabled types: no new capture; existing cards stay readable.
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
- Classes with inheritance (`parent`) including `Problem`, `Outcome`
- Relations: `derives_from`, `supersedes`, `contradicts`, `related_to`, `mentions`, `solves`, `verifies`, `results_in`, `part_of`
- Problem resolution: inbound `solves` + `verifies` → `kmind_problem_status` (`open` | `addressed` | `verified`)

## Config

- Vault path, embedding, capture, adapters, healthCheck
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

## SQLite

See `packages/core/src/storage/migrations/schema.sql`.
Index must be rebuildable from Markdown (`rebuildFromMarkdown`).
