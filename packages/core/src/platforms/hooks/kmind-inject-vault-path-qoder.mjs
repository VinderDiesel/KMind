#!/usr/bin/env node
/**
 * Qoder / Qoder CN PreToolUse hook: inject the session project's vaultPath
 * into global KMind MCP calls. The IDE MCP host does not send roots and its
 * cwd is `/`, so the shared stdio server cannot locate `.kmind-knowledge`.
 *
 * Qoder CLI PreToolUse payload includes `cwd`. Both CLI and IDE apply
 * `hookSpecificOutput.updatedInput` onto the tool arguments.
 *
 * Fail-open: any parse/IO error allows the original tool call through.
 */
import fs from 'node:fs';
import path from 'node:path';

const VAULT_DIR = '.kmind-knowledge';

function writeOut(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function allow(updatedInput) {
  if (updatedInput) {
    writeOut({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'allow',
        updatedInput,
      },
    });
    return;
  }
  writeOut({});
}

function asPath(raw) {
  let p = String(raw ?? '');
  if (p.startsWith('file://')) {
    try {
      p = decodeURIComponent(new URL(p).pathname);
    } catch {
      /* keep original */
    }
  }
  return p;
}

/**
 * Walk upward from a workspace path looking for `.kmind-knowledge/config.yaml`.
 * @param {string} start
 * @returns {string | null}
 */
function findProjectVault(start) {
  if (!start) return null;
  let dir = path.resolve(start);
  if (path.basename(dir) === VAULT_DIR) {
    if (fs.existsSync(path.join(dir, 'config.yaml'))) return dir;
    dir = path.dirname(dir);
  }
  for (;;) {
    const candidate = path.join(dir, VAULT_DIR);
    if (fs.existsSync(path.join(candidate, 'config.yaml'))) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function vaultFromSession(payload) {
  const roots = payload.workspace_roots || payload.workspaceRoots;
  if (Array.isArray(roots)) {
    for (const raw of roots) {
      const vault = findProjectVault(asPath(raw));
      if (vault) return vault;
    }
  }
  return findProjectVault(asPath(payload.cwd || payload.working_directory || ''));
}

function isKmindToolName(name) {
  const n = String(name ?? '');
  return n.includes('kmind_') || n.includes('kmind__');
}

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isPersonalOnly(args) {
  return isRecord(args) && (args.scope === 'personal' || args.project === 'personal');
}

function parseInput(payload) {
  const raw = payload.tool_input ?? payload.toolInput ?? {};
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw);
    } catch {
      return {};
    }
  }
  return isRecord(raw) ? raw : {};
}

try {
  const raw = fs.readFileSync(0, 'utf8');
  const payload = JSON.parse(raw || '{}');
  const name = String(payload.tool_name || payload.toolName || '');
  if (!isKmindToolName(name)) {
    allow();
    process.exit(0);
  }
  const input = parseInput(payload);
  if (typeof input.vaultPath === 'string' && input.vaultPath.trim()) {
    allow();
    process.exit(0);
  }
  if (isPersonalOnly(input)) {
    allow();
    process.exit(0);
  }
  const vault = vaultFromSession(payload);
  if (!vault) {
    allow();
    process.exit(0);
  }
  allow({ ...input, vaultPath: vault });
} catch {
  allow();
}
