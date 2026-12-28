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
    options: { followClientRoots: boolean },
  ): Promise<Client> {
    const runtime = await createMcpRuntime(personal);
    const server = createMcpSdkServer(runtime, options);
    const client = new Client(
      { name: 'roots-test', version: '1.0.0' },
      { capabilities: { roots: { listChanged: true } } },
    );
    client.setRequestHandler(ListRootsRequestSchema, async () => ({
      roots: roots.current.map((p) => ({ uri: pathToFileURL(p).href })),
    }));
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    return client;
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
});
