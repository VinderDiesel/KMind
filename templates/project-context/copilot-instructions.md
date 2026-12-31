# Copilot — project

（项目特有说明可写在上方。）

<!-- kmind:agent-protocol:start -->
## KMind

Follow **AGENTS.md** (KMind team knowledge protocol: trigger table + negative list + 3-level fallback).
Query `kmind_pack` with scenario words before implementing shared modules/tables (one `brief` call; skip if already recalled this session); first reply with the task result. Only when knowledge-base cleanup follows, then state that this turn is finished and tell the user that cleanup is next, does not affect code, and they may leave or wait. If there is no knowledge-base step after the reply, do not add that finished sentence. Then capture via `kmind_capture_suggest` → `kmind_capture`.
If `.kmind-knowledge/run/agent-health.json` exists and `ok` is false, do not call KMind MCP or CLI this session; read Markdown and continue the current task. Corrupt files count as missing. Otherwise, if MCP tools are unavailable, use the CLI equivalents (`kmind pack "<scenario>" --detail brief`); as a last resort read `.kmind-knowledge/FEATURE_TREE.md` + `knowledge/` directly and say recall may be incomplete.
Diagnose KMind failure only once: read `.kmind-knowledge/run/agent-health.json` first (corrupt files count as missing). If KMind fails, run `kmind doctor --agent --platform <current IDE> --json --write-health`, tell the user the fixes, and continue the current task. If the CLI is missing, write a complete circuit-breaker JSON with `ok:false`, `diagnosedAt`, `repoRoot`, and `issues[].code/message/fix`. After the user applies the fixes, rerun that command or `kmind setup agent <current IDE>` to clear the circuit breaker. Do not clone, build, or install KMind.
<!-- kmind:agent-protocol:end -->

