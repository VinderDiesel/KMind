import { describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { QoderCnAdapter } from '../../packages/adapters/qoder-cn/src/index.js';
import { TraeCnAdapter } from '../../packages/adapters/trae-cn/src/index.js';
import { QoderAdapter } from '../../packages/adapters/qoder/src/index.js';

describe('CN edition adapters', () => {
  it('given QoderAdapter default when inspect then keeps qoder identity', () => {
    const a = new QoderAdapter();
    expect(a.name).toBe('qoder');
    expect(a.getMcpConfig().targetPath).toBe(path.join(os.homedir(), '.qoder', 'mcp.json'));
  });

  it('given QoderCnAdapter when inspect then targets .qoder-cn', () => {
    const a = new QoderCnAdapter();
    expect(a.name).toBe('qoder-cn');
    expect(a.getMcpConfig().targetPath).toBe(
      path.join(os.homedir(), '.qoder-cn', 'mcp.json'),
    );
  });

  it('given TraeCnAdapter when inspect then targets .trae-cn mcp.json', () => {
    const a = new TraeCnAdapter();
    expect(a.name).toBe('trae-cn');
    const cfg = a.getMcpConfig();
    expect(cfg.targetPath).toBe(path.join(os.homedir(), '.trae-cn', 'mcp.json'));
    expect(cfg.content).toHaveProperty('mcpServers');
  });

  it('given jsonl session when parseSession then record carries CN terminal id', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-cn-adapter-'));
    try {
      const file = path.join(dir, 's1.jsonl');
      await fs.writeFile(
        file,
        [
          JSON.stringify({ role: 'user', content: 'hi', timestamp: '2026-12-16T00:00:00.000Z' }),
          JSON.stringify({ role: 'assistant', content: 'hello', timestamp: '2026-12-16T00:00:01.000Z' }),
        ].join('\n'),
        'utf8',
      );
      const qoder = await new QoderCnAdapter().parseSession(file);
      expect(qoder.terminal).toBe('qoder-cn');
      expect(qoder.messages).toHaveLength(2);
      const trae = await new TraeCnAdapter().parseSession(file);
      expect(trae.terminal).toBe('trae-cn');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
