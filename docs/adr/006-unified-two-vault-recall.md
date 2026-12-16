# ADR-006: Unified two-vault recall (query-time fusion)

## Status

Accepted (2026-12)

## Context

KMind keeps a **project vault** (`.kmind-knowledge/`, team git) and a **personal vault** (`~/.kmind` or XDG) for cross-project experience. Agents need one recall surface without mirroring personal cards into every repo.

## Decision

1. **Fuse at query time** — `pack` / `search` merge project + personal hits via RRF (`search.scope`, `personalWeight`, `personalMaxRatio`). No background mirror into project `knowledge/`.
2. **Weighting** — Project scores stay at 1.0; personal hits are scaled (default `0.85`) and capped by ratio so team cards win ties; strong scenario match can still surface `[E]` experience cards.
3. **Write gate** — `recall.gate=block` applies only to **project** capture (`kmind capture`, `kmind_capture`). Personal experience writes use the personal vault audit path and are not blocked by project pack logs.
4. **Organize** — Project vault `organize.mode`: `off` | `proposals` (scan + audit, no writes) | `auto` (LLM build only when `organize.autoReview` is wizard-defined). Scheduled via machine-local `schedules.yaml` + cross-vault daemon.

## Consequences

- Missing personal vault degrades to project-only recall (no error on read).
- `kmind doctor` validates personal vault, registry, daemon, recent recall, and evolution open count.
- `AGENTS.md` protocol: start tasks with `kmind_pack` — focus may include `vault: personal` briefs.