import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  RootsListChangedNotificationSchema,
} from '@modelcontextprotocol/sdk/types.js';
import {
  createQueryEngine,
  createScopedQueryEngine,
  createVault,
  ensureVaultIndex,
  findProjectVault,
  resolveVaultRoot,
  resolvePersonalVaultRoot,
  PROJECT_VAULT_DIRNAME,
  SqliteStore,
  type QueryEngine,
  type Vault,
} from '@kmind/core';
import type { KMindConfig } from '@kmind/shared';
import { MCP_TOOLS } from './tools.js';
import { handleToolCall } from './handlers.js';
import {
  missingVaultPathError,
  resolveExplicitProjectVault,
  toolNeedsProjectVault,
  type LocateMode,
} from './vault-locate.js';
export interface McpRuntime {
  vault: Vault;
  store: SqliteStore;
  engine: QueryEngine;
  config: KMindConfig;
  personalVaultPath?: string | null;
  projectVaultPath?: string | null;
  personalVaultAvailable: boolean;
  personalVault?: Vault | null;
  personalStore?: SqliteStore | null;
  personalEngine?: QueryEngine | null;
  locateMode?: LocateMode;
}

export interface McpHttpOptions {
  vaultRoot?: string;
  host?: string;
  port?: number;
}

export interface McpHttpServer {
  host: string;
  port: number;
  url: string;
  close: () => Promise<void>;
}

async function tryPersonalHolder(): Promise<{
  vault: Vault;
  store: SqliteStore;
  engine: QueryEngine;
} | null> {
  try {
    const root = await resolvePersonalVaultRoot();
    const vault = createVault(root);
    if (!(await vault.exists())) return null;
    const config = await vault.getConfig();
    if (config.experience?.enabled === false) return null;
    const store = new SqliteStore(vault.indexPath);
    await store.migrate();
    await ensureVaultIndex(vault, store);
    return { vault, store, engine: createQueryEngine(vault, store) };
  } catch {
    return null;
  }
}

/**
 * Open vault + store + query engine for MCP.
 * When the opened vault is a project `.kmind-knowledge`, fuse with the personal vault for search/pack. Startup without `--vault` opens the personal vault; the session project is resolved later from roots, an injected vaultPath, or a stdio cwd that actually sits inside a project.
 */
export async function createMcpRuntime(vaultRoot?: string): Promise<McpRuntime> {
  const root = await resolveVaultRoot({ explicit: vaultRoot });
  const vault = createVault(root);
  if (!(await vault.exists())) {
    await vault.init();
  }
  const store = new SqliteStore(vault.indexPath);
  await store.migrate();
  await ensureVaultIndex(vault, store);
  const config = await vault.getConfig();

  const isProject = root.split(/[/\\]/).includes(PROJECT_VAULT_DIRNAME);
  const personal = isProject ? await tryPersonalHolder() : null;
  const personalSelf = !isProject
    ? { vault, store, engine: createQueryEngine(vault, store) }
    : null;

  let engine: QueryEngine;
  if (isProject && personal) {
    engine = createScopedQueryEngine({
      project: {
        vault,
        engine: createQueryEngine(vault, store),
        name: 'project',
      },
      personal: {
        vault: personal.vault,
        engine: personal.engine,
        name: 'personal',
      },
      personalWeight: config.search?.personalWeight,
      rrfK: config.search?.rrfK,
      personalMaxRatio: config.search?.personalMaxRatio,
      defaultScope: config.search?.scope ?? 'all',
    });
  } else {
    engine = createQueryEngine(vault, store);
  }

  return {
    vault,
    store,
    engine,
    config,
    projectVaultPath: isProject ? root : null,
    personalVaultPath: personal?.vault.root ?? (isProject ? null : root),
    personalVaultAvailable: Boolean(personal) || (!isProject && (await vault.exists())),
    personalVault: personal?.vault ?? personalSelf?.vault ?? null,
    personalStore: personal?.store ?? personalSelf?.store ?? null,
    personalEngine: personal?.engine ?? personalSelf?.engine ?? null,
    locateMode: isProject ? 'pin' : 'unresolved',
  };
}

export interface McpSdkServerOptions {
  /**
   * Re-resolve the vault from the client's workspace roots (MCP `roots/list`)
   * after initialize and on `roots/list_changed`. Lets one global MCP entry
   * serve whichever project the IDE window has open, even when the client
   * spawns the server outside the workspace. Ignored when the client does not
   * advertise the `roots` capability; never use together with an explicit pin.
   */
  followClientRoots?: boolean;
  /**
   * When the client does not advertise MCP roots, locate a project vault by
   * walking up from the stdio process cwd. Shared hosts whose cwd is outside
   * every project stay unresolved. HTTP daemons must leave this off.
   */
  allowCwdLocate?: boolean;
  /** Override process cwd (tests). */
  locateCwd?: () => string;
}

const ROOTS_TIMEOUT_MS = 5_000;

/**
 * Vault for the client's workspace roots: first root inside a project vault,
 * otherwise the personal vault. Null when the client exposes no file roots.
 */
async function vaultRootFromClientRoots(server: Server): Promise<string | null> {
  if (!server.getClientCapabilities()?.roots) return null;
  const { roots } = await server.listRoots(undefined, { timeout: ROOTS_TIMEOUT_MS });
  const dirs = roots
    .map((r) => r.uri)
    .filter((uri) => uri.startsWith('file:'))
    .map((uri) => fileURLToPath(uri));
  if (dirs.length === 0) return null;
  for (const dir of dirs) {
    const project = await findProjectVault(dir);
    if (project) return project;
  }
  return resolvePersonalVaultRoot();
}

/**
 * Build an MCP SDK Server wired to KMind tools.
 */
export function createMcpSdkServer(
  runtime: McpRuntime,
  options: McpSdkServerOptions = {},
): Server {
  const server = new Server(
    { name: 'kmind', version: '0.1.0' },
    { capabilities: { tools: {} } },
  );

  let current = runtime;
  let sessionLocateMode: LocateMode = options.followClientRoots
    ? 'unresolved'
    : runtime.projectVaultPath
      ? 'pin'
      : 'unresolved';
  let rootsSync: Promise<void> = Promise.resolve();
  const runtimes = new Map<string, McpRuntime>([[runtime.vault.root, runtime]]);
  const runtimeFor = async (root: string): Promise<McpRuntime> => {
    const cached = runtimes.get(root);
    if (cached) return cached;
    const next = await createMcpRuntime(root);
    runtimes.set(root, next);
    return next;
  };
  const syncFromRoots = (): void => {
    if (!options.followClientRoots) return;
    rootsSync = rootsSync
      .then(async () => {
        const advertisedRoots = Boolean(server.getClientCapabilities()?.roots);
        const root = await vaultRootFromClientRoots(server);
        if (root) {
          const next = await runtimeFor(root);
          current = next;
          sessionLocateMode = next.projectVaultPath ? 'roots' : 'unresolved';
          return;
        }
        // Clients that advertise roots own session location. Do not guess from
        // cwd when that list is empty or failed.
        if (advertisedRoots || !options.allowCwdLocate) return;
        const cwd = options.locateCwd?.() ?? process.cwd();
        const project = await findProjectVault(cwd);
        if (!project) return;
        const next = await runtimeFor(project);
        current = next;
        sessionLocateMode = 'cwd';
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        process.stderr.write(`[kmind] roots sync failed, keep ${current.vault.root}: ${message}\n`);
      });
  };
  if (options.followClientRoots) {
    server.oninitialized = syncFromRoots;
    server.setNotificationHandler(RootsListChangedNotificationSchema, async () => {
      syncFromRoots();
    });
  }

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: MCP_TOOLS.map(({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema,
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    if (options.followClientRoots && !current.projectVaultPath) {
      syncFromRoots();
    }
    await rootsSync;
    const args = (req.params.arguments ?? {}) as Record<string, unknown>;
    let rt = current;
    let locateMode = sessionLocateMode;
    const explicit =
      typeof args.vaultPath === 'string' ? args.vaultPath.trim() : '';
    if (explicit) {
      try {
        const root = await resolveExplicitProjectVault(explicit);
        rt = await runtimeFor(root);
        locateMode = 'explicit';
      } catch (err) {
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify({
                error: 'invalid_vault_path',
                message: err instanceof Error ? err.message : String(err),
              }),
            },
          ],
          isError: true,
        };
      }
    } else if (
      toolNeedsProjectVault(req.params.name, args) &&
      !rt.projectVaultPath
    ) {
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify(missingVaultPathError()),
          },
        ],
        isError: true,
      };
    }
    return handleToolCall(req.params.name, args, {
      vault: rt.vault,
      engine: rt.engine,
      store: rt.store,
      autoApprove: rt.config.mcp.autoApprove,
      personalVaultPath: rt.personalVaultPath,
      projectVaultPath: rt.projectVaultPath,
      personalVaultAvailable: rt.personalVaultAvailable,
      personalVault: rt.personalVault,
      personalStore: rt.personalStore,
      personalEngine: rt.personalEngine,
      locateMode,
    });
  });

  return server;
}

/**
 * Start KMind MCP server over stdio (IDE default).
 * Without an explicit `--vault`, follows the client's workspace roots.
 */
export async function startMcpServer(vaultRoot?: string): Promise<void> {
  const runtime = await createMcpRuntime(
    vaultRoot ?? (await resolvePersonalVaultRoot()),
  );
  const server = createMcpSdkServer(runtime, {
    followClientRoots: !vaultRoot,
    allowCwdLocate: !vaultRoot,
  });
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

/**
 * Start KMind MCP over Streamable HTTP (suitable for --daemon).
 * Listens on 127.0.0.1 by default. POST/GET/DELETE `/mcp`.
 */
export async function startMcpHttpServer(
  options: McpHttpOptions = {},
): Promise<McpHttpServer> {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 7822;
  const runtime = await createMcpRuntime(
    options.vaultRoot ?? (await resolvePersonalVaultRoot()),
  );

  const httpServer = createServer((req, res) => {
    void handleHttpRequest(runtime, !options.vaultRoot, req, res);
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(port, host, () => resolve());
  });

  const addr = httpServer.address();
  const boundPort = addr && typeof addr === 'object' ? addr.port : port;

  return {
    host,
    port: boundPort,
    url: `http://${host}:${boundPort}/mcp`,
    close: () =>
      new Promise((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
        runtime.store.close();
      }),
  };
}

async function handleHttpRequest(
  runtime: McpRuntime,
  followClientRoots: boolean,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);

  if (req.method === 'GET' && url.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, name: 'kmind', transport: 'http' }));
    return;
  }

  if (url.pathname !== '/mcp') {
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Not found' }));
    return;
  }

  try {
    const server = createMcpSdkServer(runtime, { followClientRoots });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    await server.connect(transport);
    const parsedBody = await readJsonBody(req);
    await transport.handleRequest(req, res, parsedBody);
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          error: { code: -32603, message },
          id: null,
        }),
      );
    }
  }
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  if (req.method === 'GET' || req.method === 'DELETE' || req.method === 'HEAD') {
    return undefined;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  if (chunks.length === 0) return undefined;
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return undefined;
  return JSON.parse(raw) as unknown;
}

export { createVault, type Vault };
