import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Adapter, McpConfigTemplate } from '@kmind/core';
import type { SessionMessage, SessionRecord } from '@kmind/shared';
import { SessionRecordSchema } from '@kmind/shared';

/**
 * Trae CN adapter.
 *
 * Detects the Trae CN desktop install (`~/.trae-cn` or the "Trae CN" app
 * support directory). Session transcripts are best-effort: Trae currently
 * keeps chat state in internal storage, so we only pick up plain JSONL
 * session files under `~/.trae-cn/sessions` (and future stable layouts)
 * when they exist.
 */
export class TraeCnAdapter implements Adapter {
  readonly name = 'trae-cn';
  readonly version = '1.0.0';

  async detect(): Promise<boolean> {
    const candidates = [
      path.join(os.homedir(), '.trae-cn'),
      path.join(os.homedir(), 'Library', 'Application Support', 'Trae CN'),
    ];
    for (const c of candidates) {
      try {
        await fs.access(c);
        return true;
      } catch {
        /* next */
      }
    }
    return false;
  }

  async getSessionPaths(): Promise<string[]> {
    return walkJsonl(path.join(os.homedir(), '.trae-cn', 'sessions'));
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
      targetPath: path.join(os.homedir(), '.trae-cn', 'mcp.json'),
      content: {
        mcpServers: {
          kmind: { command: 'kmind', args: ['mcp-serve'] },
        },
      },
    };
  }
}

export default TraeCnAdapter;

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
