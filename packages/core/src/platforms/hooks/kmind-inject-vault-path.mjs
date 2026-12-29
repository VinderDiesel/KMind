#!/usr/bin/env node
/**
 * Cursor preToolUse hook: inject the session project's vaultPath into
 * global KMind MCP calls. Agent Host does not send MCP roots, so the
 * shared stdio server cannot locate `.kmind-knowledge` on its own.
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
    writeOut({ permission: 'allow', updated_input: updatedInput });
    return;
  }
  writeOut({ permission: 'allow' });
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
 * Walk upward from a workspace root looking for `.kmind-knowledge/config.yaml`.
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

/**
 * @param {unknown} roots
 * @returns {string | null}
 */
function vaultFromRoots(roots) {
  if (!Array.isArray(roots)) return null;
  for (const raw of roots) {
    const vault = findProjectVault(asPath(raw));
    if (vault) return vault;
  }
  return null;
}

function isKmindToolName(name) {
  const n = String(name ?? '');
  return n.startsWith('kmind_') || /(?:^|:)kmind_/.test(n);
}

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isPersonalOnly(args) {
  return isRecord(args) && (args.scope === 'personal' || args.project === 'personal');
}

/**
 * @param {Record<string, unknown>} args
 * @param {string | null} vault
 * @returns {{ args: Record<string, unknown>, changed: boolean }}
 */
function injectVaultPath(args, vault) {
  const next = { ...args };
  if (typeof next.vaultPath === 'string' && next.vaultPath.trim()) {
    return { args: next, changed: false };
  }
  if (isPersonalOnly(next) || !vault) {
    return { args: next, changed: false };
  }
  next.vaultPath = vault;
  return { args: next, changed: true };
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
  const input = parseInput(payload);
  const vault = vaultFromRoots(payload.workspace_roots || payload.workspaceRoots || []);

  if (name === 'CallDynamicTool' || name === 'CallMcpTool') {
    const ns = String(input.namespace || input.server || '');
    const inner = String(input.toolName || input.tool_name || '');
    if (ns.includes('kmind') || isKmindToolName(inner)) {
      const args = isRecord(input.arguments) ? input.arguments : {};
      const next = injectVaultPath(args, vault);
      if (next.changed) {
        allow({ ...input, arguments: next.args });
        process.exit(0);
      }
    }
    allow();
    process.exit(0);
  }

  if (isKmindToolName(name)) {
    const next = injectVaultPath(input, vault);
    if (next.changed) {
      allow(next.args);
      process.exit(0);
    }
  }

  allow();
} catch {
  allow();
}
