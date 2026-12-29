import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createVault, PROJECT_VAULT_DIRNAME } from '@kmind/core';
import { createMcpRuntime, createMcpSdkServer } from './server.js';

interface VaultsReply {
  projectVault: string | null;
  writeVault: string;
}

describe('createMcpSdkServer followClientRoots', () => {
  let dir: string;
  let personal: string;
  let prevPersonalEnv: string | undefined;

  beforeEach(async () => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'kmind-mcp-roots-')));
    personal = path.join(dir, 'personal');
    prevPersonalEnv = process.env.KMIND_PERSONAL_VAULT;
    process.env.KMIND_PERSONAL_VAULT = personal;
    await createVault(personal).init();
  });

  afterEach(() => {
    if (prevPersonalEnv === undefined) delete process.env.KMIND_PERSONAL_VAULT;
    else process.env.KMIND_PERSONAL_VAULT = prevPersonalEnv;
    rmSync(dir, { recursive: true, force: true });
  });

  async function makeProject(name: string): Promise<string> {
    const repo = path.join(dir, name);
    mkdirSync(repo, { recursive: true });
    await createVault(path.join(repo, PROJECT_VAULT_DIRNAME)).init();
    return repo;
  }

  async function connect(
    roots: { current: string[] },
    options: { followClientRoots: boolean; advertiseRoots?: boolean },
  ): Promise<Client> {
    const runtime = await createMcpRuntime(personal);
    const server = createMcpSdkServer(runtime, options);
    const advertiseRoots = options.advertiseRoots !== false;
    const client = new Client(
      { name: 'roots-test', version: '1.0.0' },
      advertiseRoots ? { capabilities: { roots: { listChanged: true } } } : {},
    );
    if (advertiseRoots) {
      client.setRequestHandler(ListRootsRequestSchema, async () => ({
        roots: roots.current.map((p) => ({ uri: pathToFileURL(p).href })),
      }));
    }
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    return client;
  }

  async function callJson(
    client: Client,
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ isError?: boolean; body: Record<string, unknown> }> {
    const res = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    return {
      isError: res.isError,
      body: JSON.parse(res.content[0]!.text) as Record<string, unknown>,
    };
  }

  async function vaults(client: Client): Promise<VaultsReply> {
    const res = (await client.callTool({ name: 'kmind_vaults', arguments: {} })) as {
      content: Array<{ text: string }>;
    };
    return JSON.parse(res.content[0]!.text) as VaultsReply;
  }

  it('given workspace root with project vault when tool called then writes project vault', async () => {
    const repo = await makeProject('repo-a');
    const client = await connect({ current: [repo] }, { followClientRoots: true });

    const reply = await vaults(client);

    expect(reply.writeVault).toBe(path.join(repo, PROJECT_VAULT_DIRNAME));
    expect(reply.projectVault).toBe(path.join(repo, PROJECT_VAULT_DIRNAME));
    await client.close();
  });

  it('given workspace switches project when roots change then follows new project', async () => {
    const repoA = await makeProject('repo-a');
    const repoB = await makeProject('repo-b');
    const roots = { current: [repoA] };
    const client = await connect(roots, { followClientRoots: true });
    expect((await vaults(client)).writeVault).toBe(path.join(repoA, PROJECT_VAULT_DIRNAME));

    roots.current = [repoB];
    await client.sendRootsListChanged();

    expect((await vaults(client)).writeVault).toBe(path.join(repoB, PROJECT_VAULT_DIRNAME));
    await client.close();
  });

  it('given workspace without project vault when tool called then writes personal vault', async () => {
    const plain = path.join(dir, 'plain');
    mkdirSync(plain);
    const client = await connect({ current: [plain] }, { followClientRoots: true });

    const reply = await vaults(client);

    expect(reply.writeVault).toBe(personal);
    expect(reply.projectVault).toBeNull();
    await client.close();
  });

  it('given multi-root workspace when one root has project vault then uses it', async () => {
    const plain = path.join(dir, 'plain');
    mkdirSync(plain);
    const repo = await makeProject('repo-a');
    const client = await connect({ current: [plain, repo] }, { followClientRoots: true });

    expect((await vaults(client)).writeVault).toBe(path.join(repo, PROJECT_VAULT_DIRNAME));
    await client.close();
  });

  it('given explicit vault pin when roots point elsewhere then keeps pinned vault', async () => {
    const repo = await makeProject('repo-a');
    const client = await connect({ current: [repo] }, { followClientRoots: false });

    expect((await vaults(client)).writeVault).toBe(personal);
    await client.close();
  });

  it('given client without roots when pack omits vaultPath then rejects instead of personal fallback', async () => {
    const runtime = await createMcpRuntime(personal);
    const server = createMcpSdkServer(runtime, {
      followClientRoots: true,
      allowCwdLocate: true,
      locateCwd: () => dir,
    });
    const client = new Client(
      { name: 'roots-test', version: '1.0.0' },
      { capabilities: {} },
    );
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);

    const reply = await callJson(client, 'kmind_pack', {
      query: '会话定位',
      detail: 'brief',
    });

    expect(reply.isError).toBe(true);
    expect(reply.body.error).toBe('vault_path_required');
    await client.close();
  });

  it('given explicit vaultPath when session cannot locate then opens that project vault', async () => {
    const repo = await makeProject('repo-a');
    const client = await connect(
      { current: [] },
      { followClientRoots: true, advertiseRoots: false },
    );

    const located = await callJson(client, 'kmind_vaults', {
      vaultPath: repo,
    });
    const pack = await callJson(client, 'kmind_status', {
      vaultPath: path.join(repo, PROJECT_VAULT_DIRNAME),
    });

    expect(located.body.projectVault).toBe(path.join(repo, PROJECT_VAULT_DIRNAME));
    expect(located.body.personalVault).toBe(personal);
    expect(located.body.locateMode).toBe('explicit');
    expect(pack.isError).not.toBe(true);
    await client.close();
  });

  it('given workspace root when vaults called then reports roots locate and personal vault', async () => {
    const repo = await makeProject('repo-a');
    const client = await connect({ current: [repo] }, { followClientRoots: true });
    const reply = await callJson(client, 'kmind_vaults', {});

    expect(reply.body.projectVault).toBe(path.join(repo, PROJECT_VAULT_DIRNAME));
    expect(reply.body.personalVault).toBe(personal);
    expect(reply.body.locateMode).toBe('roots');
    await client.close();
  });

  it('given client without roots when stdio cwd is inside a project then locates that vault', async () => {
    const repo = await makeProject('repo-cwd');
    const runtime = await createMcpRuntime(personal);
    const server = createMcpSdkServer(runtime, {
      followClientRoots: true,
      allowCwdLocate: true,
      locateCwd: () => repo,
    });
    const client = new Client(
      { name: 'cwd-test', version: '1.0.0' },
      { capabilities: {} },
    );
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);

    const reply = await callJson(client, 'kmind_vaults', {});

    expect(reply.body.projectVault).toBe(path.join(repo, PROJECT_VAULT_DIRNAME));
    expect(reply.body.locateMode).toBe('cwd');
    await client.close();
  });

  it('given client that advertises empty roots when cwd is inside a project then stays unresolved', async () => {
    const repo = await makeProject('repo-cwd');
    const runtime = await createMcpRuntime(personal);
    const server = createMcpSdkServer(runtime, {
      followClientRoots: true,
      allowCwdLocate: true,
      locateCwd: () => repo,
    });
    const client = new Client(
      { name: 'roots-empty', version: '1.0.0' },
      { capabilities: { roots: { listChanged: true } } },
    );
    client.setRequestHandler(ListRootsRequestSchema, async () => ({ roots: [] }));
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);

    const reply = await callJson(client, 'kmind_pack', {
      query: '会话定位',
      detail: 'brief',
    });

    expect(reply.isError).toBe(true);
    expect(reply.body.error).toBe('vault_path_required');
    await client.close();
  });
});
