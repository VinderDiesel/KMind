import { describe, expect, it } from 'vitest';
import {
  PlatformDescriptorSchema,
  PluginLedgerSchema,
} from './platform.schema.js';

const validDescriptor = {
  id: 'openclaw',
  label: 'OpenClaw',
  versionRange: '>=0.9 <1.0',
  docsUrl: 'https://docs.openclaw.ai',
  install: {
    kind: 'config-inject',
    mcpConfigPath: '~/.openclaw/mcp.json',
    format: 'json',
    mcpKeyPath: ['mcpServers'],
  },
  skills: {
    dir: '~/.openclaw/skills',
    projectDir: '.openclaw/skills',
  },
  sessions: [
    {
      glob: '~/.local/state/openclaw/sessions/**/*.jsonl',
      format: 'claude-jsonl',
      projectFrom: 'cwd',
    },
  ],
  verify: {
    command: ['openclaw', '--version'],
  },
};

describe('PlatformDescriptorSchema', () => {
  it('given valid descriptor when parse then succeeds', () => {
    const result = PlatformDescriptorSchema.safeParse(validDescriptor);
    expect(result.success).toBe(true);
  });

  it('given missing install when parse then fails', () => {
    const { install: _omit, ...rest } = validDescriptor;
    const result = PlatformDescriptorSchema.safeParse(rest);
    expect(result.success).toBe(false);
  });

  it('given illegal format when parse then fails', () => {
    const result = PlatformDescriptorSchema.safeParse({
      ...validDescriptor,
      install: { ...validDescriptor.install, format: 'xml' },
    });
    expect(result.success).toBe(false);
  });

  it('given toml format when parse then succeeds', () => {
    const result = PlatformDescriptorSchema.safeParse({
      ...validDescriptor,
      install: { ...validDescriptor.install, format: 'toml' },
    });
    expect(result.success).toBe(true);
  });

  it('given config-inject without any path when parse then fails', () => {
    const result = PlatformDescriptorSchema.safeParse({
      ...validDescriptor,
      install: {
        kind: 'config-inject',
        format: 'json',
        mcpKeyPath: ['mcpServers'],
      },
    });
    expect(result.success).toBe(false);
  });

  it('given project-only config-inject when parse then succeeds', () => {
    const result = PlatformDescriptorSchema.safeParse({
      ...validDescriptor,
      install: {
        kind: 'config-inject',
        projectMcpConfigPath: '.mcp.json',
        format: 'json',
        mcpKeyPath: ['mcpServers'],
      },
    });
    expect(result.success).toBe(true);
  });

  it('given ~-rooted projectMcpConfigPath when parse then fails', () => {
    const result = PlatformDescriptorSchema.safeParse({
      ...validDescriptor,
      install: {
        kind: 'config-inject',
        mcpConfigPath: validDescriptor.install.mcpConfigPath,
        projectMcpConfigPath: '~/.trae/mcp.json',
        format: 'json',
        mcpKeyPath: ['mcpServers'],
      },
    });
    expect(result.success).toBe(false);
  });

  it('given invalid id when parse then fails', () => {
    const result = PlatformDescriptorSchema.safeParse({
      ...validDescriptor,
      id: 'OpenClaw',
    });
    expect(result.success).toBe(false);
  });
});

describe('PluginLedgerSchema', () => {
  it('given valid ledger when parse then succeeds', () => {
    const result = PluginLedgerSchema.safeParse({
      version: '1',
      installed: {
        openclaw: {
          id: 'openclaw',
          label: 'OpenClaw',
          kind: 'config-inject',
          installedAt: '2026-12-14T02:00:00.000Z',
          files: [
            {
              path: '/tmp/home/.openclaw/mcp.json',
              keysWritten: ['mcpServers.kmind'],
              bakPath: '/tmp/home/.openclaw/mcp.json.kmind.bak',
            },
          ],
          skillsDirs: ['/tmp/home/.openclaw/skills'],
          sessionSources: [
            {
              platform: 'openclaw',
              glob: '~/.local/state/openclaw/sessions/**/*.jsonl',
              format: 'claude-jsonl',
            },
          ],
        },
      },
    });
    expect(result.success).toBe(true);
  });

  it('given wrong version when parse then fails', () => {
    const result = PluginLedgerSchema.safeParse({
      version: '2',
      installed: {},
    });
    expect(result.success).toBe(false);
  });
});
