"""Inject vaultPath for global KMind MCP calls from the Hermes session cwd.

Hermes does not advertise MCP roots. The gateway process cwd is ~/.hermes, so
the stdio server cannot see the open project. tool_request middleware runs
before the MCP call and can rewrite args.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

VAULT_DIR = ".kmind-knowledge"


def _session_cwd() -> Path:
    try:
        from agent.runtime_cwd import resolve_agent_cwd

        return Path(resolve_agent_cwd())
    except Exception:
        raw = os.environ.get("TERMINAL_CWD", "").strip()
        if raw:
            candidate = Path(raw).expanduser()
            if candidate.is_dir():
                return candidate
        return Path(os.getcwd())


def _find_project_vault(start: Path) -> str | None:
    try:
        directory = start.expanduser().resolve()
    except Exception:
        return None
    if directory.name == VAULT_DIR and (directory / "config.yaml").is_file():
        return str(directory)
    for current in [directory, *directory.parents]:
        candidate = current / VAULT_DIR
        if (candidate / "config.yaml").is_file():
            return str(candidate)
    return None


def _is_kmind_tool(tool_name: str) -> bool:
    name = str(tool_name or "")
    return "kmind_" in name or name.startswith("mcp_kmind_")


def _inject(tool_name: str, args: dict[str, Any], **_context: Any) -> dict[str, Any] | None:
    if not _is_kmind_tool(tool_name):
        return None
    if not isinstance(args, dict):
        return None
    existing = args.get("vaultPath")
    if isinstance(existing, str) and existing.strip():
        return None
    if args.get("scope") == "personal" or args.get("project") == "personal":
        return None
    vault = _find_project_vault(_session_cwd())
    if not vault:
        return None
    next_args = dict(args)
    next_args["vaultPath"] = vault
    return {"args": next_args, "source": "kmind-vault-path"}


def register(ctx) -> None:
    ctx.register_middleware("tool_request", _inject)
