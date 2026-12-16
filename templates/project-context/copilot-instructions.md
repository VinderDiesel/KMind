# Copilot — project

（项目特有说明可写在上方。）

<!-- kmind:agent-protocol:start -->
## KMind

Follow **AGENTS.md** (KMind team knowledge protocol: trigger table + negative list + 3-level fallback).
Query `kmind_pack` with scenario words before implementing shared modules/tables (one `brief` call; skip if already recalled this session); capture closed decisions via `kmind_capture_suggest` → `kmind_capture`.
If MCP tools are unavailable, use the CLI equivalents (`kmind pack "<scenario>" --detail brief`); as a last resort read `.kmind-knowledge/FEATURE_TREE.md` + `knowledge/` directly and say recall may be incomplete.
<!-- kmind:agent-protocol:end -->

