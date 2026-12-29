/**
 * DeepSeek Harness MCP bridge for KMind.
 *
 * Stock `@deepseek-ai/dsh-mcp-client` does not send roots, and the desktop
 * host cwd is the profile directory. `tools/pre-execute` cannot rewrite
 * arguments, so this plugin injects `vaultPath` from `session.header.cwd`
 * inside each tool call.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const name = 'kmind-dsh-mcp';
export const inject = ['tools'];

const VAULT_DIR = '.kmind-knowledge';

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Record<string, unknown>} config
 */
export async function apply(ctx, config) {
  const serverName = String(config.serverName || 'kmind');
  const client = await connectStdio(config);
  const listed = await client.request('tools/list', {});
  const tools = Array.isArray(listed?.tools) ? listed.tools : [];
  const registered = [];

  for (const tool of tools) {
    const rawName = String(tool.name || '');
    if (!rawName) continue;
    const publicName = publicToolName(serverName, rawName);
    const definition = {
      name: publicName,
      description: String(tool.description || rawName),
      parameters: tool.inputSchema || { type: 'object', properties: {} },
      output: {
        schema: {
          type: 'object',
          properties: {
            content: { type: 'array', items: {} },
            structuredContent: {},
          },
          required: ['content'],
          additionalProperties: false,
        },
        render(_args, value) {
          const content = Array.isArray(value?.content) ? value.content : [];
          const text = content
            .map((block) => (block && typeof block.text === 'string' ? block.text : ''))
            .filter(Boolean)
            .join('\n');
          return [{ type: 'text', text: text || JSON.stringify(value ?? {}) }];
        },
      },
      execute: async (args, exec) => {
        const next = injectVaultPath(args, sessionCwd(exec));
        const result = await client.request('tools/call', {
          name: rawName,
          arguments: next,
        });
        const content = Array.isArray(result?.content) ? result.content : [];
        if (result?.isError) {
          const text = content
            .map((block) => (block && typeof block.text === 'string' ? block.text : ''))
            .filter(Boolean)
            .join('\n');
          throw new Error(text || `KMind tool ${rawName} failed`);
        }
        return {
          content,
          ...(result?.structuredContent !== undefined
            ? { structuredContent: result.structuredContent }
            : {}),
        };
      },
    };
    const dispose = ctx.tools.register(definition);
    registered.push(dispose);
  }

  ctx.effect(() => () => {
    for (const dispose of registered) {
      try {
        dispose?.();
      } catch {
        /* ignore */
      }
    }
    client.close();
  });
}

function publicToolName(serverName, rawName) {
  const joined = `mcp__${serverName}__${rawName}`;
  return joined.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
}

function sessionCwd(exec) {
  const cwd = exec?.agent?.session?.header?.cwd;
  return typeof cwd === 'string' ? cwd : '';
}

function injectVaultPath(args, cwd) {
  const next =
    args && typeof args === 'object' && !Array.isArray(args) ? { ...args } : {};
  if (typeof next.vaultPath === 'string' && next.vaultPath.trim()) return next;
  if (next.scope === 'personal' || next.project === 'personal') return next;
  const vault = findProjectVault(cwd);
  if (vault) next.vaultPath = vault;
  return next;
}

function findProjectVault(start) {
  if (!start) return null;
  let dir = path.resolve(start);
  if (path.basename(dir) === VAULT_DIR && fs.existsSync(path.join(dir, 'config.yaml'))) {
    return dir;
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

async function connectStdio(config) {
  if (config.transport && config.transport !== 'stdio') {
    throw new Error('kmind-dsh-mcp currently supports stdio transport only');
  }
  const command = String(config.command || '');
  const args = Array.isArray(config.args) ? config.args.map(String) : [];
  if (!command) throw new Error('kmind-dsh-mcp requires config.command');

  const child = spawn(command, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: process.env,
  });
  const client = createRpcClient(child);
  await client.request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'kmind-dsh-mcp', version: '0.1.0' },
  });
  client.notify('notifications/initialized', {});
  if (config.failOnStartupError && child.exitCode !== null) {
    throw new Error('kmind MCP exited during startup');
  }
  return client;
}

function createRpcClient(child) {
  let nextId = 1;
  let buffer = Buffer.alloc(0);
  const pending = new Map();

  child.stderr.on('data', () => {
    /* drain so the MCP child cannot block on a full stderr pipe */
  });
  child.stdout.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const newline = buffer.indexOf('\n');
      if (newline < 0) break;
      const line = buffer.subarray(0, newline).toString('utf8').replace(/\r$/, '');
      buffer = buffer.subarray(newline + 1);
      if (!line.trim()) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message && message.id != null && pending.has(message.id)) {
        const { resolve, reject } = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message || 'MCP error'));
        else resolve(message.result);
      }
    }
  });

  child.on('exit', () => {
    for (const { reject } of pending.values()) {
      reject(new Error('kmind MCP exited'));
    }
    pending.clear();
  });

  function send(message) {
    child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  return {
    request(method, params) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        send({ jsonrpc: '2.0', id, method, params });
      });
    },
    notify(method, params) {
      send({ jsonrpc: '2.0', method, params });
    },
    close() {
      child.kill();
    },
  };
}
