import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Adapter, McpConfigTemplate } from '@kmind/core';
import type { SessionMessage, SessionRecord } from '@kmind/shared';
import { SessionRecordSchema } from '@kmind/shared';

export interface QoderAdapterOptions {
  /** Adapter/terminal id, e.g. `qoder` or `qoder-cn`. Defaults to `qoder`. */
  name?: string;
  /** Home-relative data directory, e.g. `.qoder` or `.qoder-cn`. */
  dirName?: string;
}

/**
 * Qoder terminal adapter. Parameterized so CN editions (`.qoder-cn`) reuse
 * the same session layout without code duplication.
 */
export class QoderAdapter implements Adapter {
  readonly name: string;
  readonly version = '1.0.0';
  private readonly dirName: string;

  constructor(options: QoderAdapterOptions = {}) {
    this.name = options.name ?? 'qoder';
    this.dirName = options.dirName ?? '.qoder';
  }

  async detect(): Promise<boolean> {
    try {
      await fs.access(path.join(os.homedir(), this.dirName));
      return true;
    } catch {
      return false;
    }
  }

  async getSessionPaths(): Promise<string[]> {
    return walkJsonl(path.join(os.homedir(), this.dirName, 'sessions'));
  }

  async parseSession(sessionPath: string): Promise<SessionRecord> {
    const raw = await fs.readFile(sessionPath, 'utf8');
    const messages: SessionMessage[] = [];
    for (const line of raw.split('\n').filter(Boolean)) {
      try {
        const obj = JSON.parse(line) as Record<string, unknown>;
        messages.push({
          role: (obj.role as SessionMessage['role']) ?? 'user',
          content: String(obj.content ?? ''),
          timestamp: String(obj.timestamp ?? new Date().toISOString()),
          toolName: obj.toolName as string | undefined,
          toolInput: obj.toolInput,
          toolOutput: obj.toolOutput,
        });
      } catch {
        /* skip */
      }
    }
    return SessionRecordSchema.parse({
      terminal: this.name,
      sessionId: path.basename(sessionPath, path.extname(sessionPath)),
      startedAt: messages[0]?.timestamp ?? new Date().toISOString(),
      messages,
      metadata: { path: sessionPath },
    });
  }

  getMcpConfig(): McpConfigTemplate {
    return {
      targetPath: path.join(os.homedir(), this.dirName, 'mcp.json'),
      content: {
        mcpServers: {
          kmind: { command: 'kmind', args: ['mcp-serve'] },
        },
      },
    };
  }
}

export default QoderAdapter;

async function walkJsonl(root: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.name.endsWith('.jsonl')) out.push(full);
    }
  }
  await walk(root);
  return out;
}
