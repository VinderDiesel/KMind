import { z } from 'zod';

export const PlatformInstallKindEnum = z.enum([
  'config-inject',
  /** Cordis-style patch file: a top-level YAML array of `{ id, name, config }` entries. */
  'cordis-patch',
  'sidecar-only',
  'gateway',
]);
export type PlatformInstallKind = z.infer<typeof PlatformInstallKindEnum>;

export const PlatformConfigFormatEnum = z.enum([
  'json',
  'jsonc',
  'yaml',
  /** TOML (e.g. Codex `config.toml`); merged via text-level section ops, comments preserved. */
  'toml',
]);
export type PlatformConfigFormat = z.infer<typeof PlatformConfigFormatEnum>;

export const PlatformSessionFormatEnum = z.enum([
  'claude-jsonl',
  'codex-jsonl',
  'acp-jsonl',
  'plain-jsonl',
  /** DeepSeek Harness v4 event stream: `{ type, seq, time, data }` lines. */
  'dsh-jsonl',
  /** Cursor chats whole-file JSON: `{ messages: [{ role, content|text, … }] }`. */
  'cursor-chats-json',
]);
export type PlatformSessionFormat = z.infer<typeof PlatformSessionFormatEnum>;

export const PlatformProjectFromEnum = z.enum([
  'cwd',
  'metadata.project',
  'none',
]);
export type PlatformProjectFrom = z.infer<typeof PlatformProjectFromEnum>;

export const PlatformInstallSchema = z
  .object({
    kind: PlatformInstallKindEnum,
    /**
     * User-home MCP config path (`~/…` supported, `{profile}` placeholder).
     * Optional when `projectMcpConfigPath` is set; at least one is required.
     */
    mcpConfigPath: z.string().min(1).optional(),
    /**
     * Repo-relative MCP config (e.g. `.trae/mcp.json`, `.mcp.json`).
     * Written when the installer receives a `repoRoot`.
     */
    projectMcpConfigPath: z.string().min(1).optional(),
    /**
     * Every MCP client for this platform sends workspace roots (`roots/list`),
     * so the unpinned global entry already follows the open project. With
     * `mcpConfigPath` set, no project-level kmind entry is written and one
     * kmind wrote earlier is removed (avoids a duplicate server). Do not set
     * this when any client of the platform omits roots (Cursor Agent Host).
     * The project path still marks the platform as repo-aware (rules, detect).
     */
    clientRoots: z.boolean().optional(),
    format: PlatformConfigFormatEnum,
    /** Dot-path segments to the MCP servers map (e.g. ["mcpServers"] or ["mcp","servers"]). */
    mcpKeyPath: z.array(z.string().min(1)).min(1).optional(),
    /** cordis-patch: loader entry id (e.g. `mcp-kmind`). */
    entryId: z.string().min(1).optional(),
    /** cordis-patch: npm package providing the MCP client plugin. */
    pluginName: z.string().min(1).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.kind === 'config-inject' && !value.mcpKeyPath) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['mcpKeyPath'],
        message: 'mcpKeyPath is required for config-inject',
      });
    }
    if (
      value.kind === 'config-inject' &&
      !value.mcpConfigPath &&
      !value.projectMcpConfigPath
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['mcpConfigPath'],
        message:
          'config-inject requires mcpConfigPath and/or projectMcpConfigPath',
      });
    }
    if (
      (value.kind === 'cordis-patch' ||
        value.kind === 'gateway' ||
        value.kind === 'sidecar-only') &&
      !value.mcpConfigPath
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['mcpConfigPath'],
        message: `mcpConfigPath is required for ${value.kind}`,
      });
    }
    if (value.projectMcpConfigPath && value.projectMcpConfigPath.startsWith('~')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['projectMcpConfigPath'],
        message: 'projectMcpConfigPath must be repo-relative, not ~-rooted',
      });
    }
    if (value.kind === 'cordis-patch' && !value.entryId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['entryId'],
        message: 'entryId is required for cordis-patch',
      });
    }
    if (value.kind === 'cordis-patch' && !value.pluginName) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['pluginName'],
        message: 'pluginName is required for cordis-patch',
      });
    }
  });
export type PlatformInstall = z.infer<typeof PlatformInstallSchema>;

export const PlatformSkillsSchema = z.object({
  dir: z.string().min(1),
  projectDir: z.string().min(1).optional(),
});
export type PlatformSkills = z.infer<typeof PlatformSkillsSchema>;

export const PlatformSessionSourceSchema = z.object({
  glob: z.string().min(1),
  format: PlatformSessionFormatEnum,
  projectFrom: PlatformProjectFromEnum.default('none'),
});
export type PlatformSessionSource = z.infer<typeof PlatformSessionSourceSchema>;

export const PlatformVerifySchema = z.object({
  command: z.array(z.string().min(1)).min(1),
});
export type PlatformVerify = z.infer<typeof PlatformVerifySchema>;

/**
 * Data-driven descriptor for a multi-agent platform (OpenClaw / Hermes / …).
 * Builtins ship as YAML; users may override under ~/.kmind/platforms/.
 */
export const PlatformDescriptorSchema = z.object({
  id: z
    .string()
    .min(1)
    .regex(/^[a-z][a-z0-9-]*$/, 'id must be kebab-case'),
  label: z.string().min(1),
  versionRange: z.string().min(1).optional(),
  docsUrl: z.string().url().optional(),
  install: PlatformInstallSchema,
  skills: PlatformSkillsSchema.optional(),
  sessions: z.array(PlatformSessionSourceSchema).default([]),
  verify: PlatformVerifySchema,
});
export type PlatformDescriptor = z.infer<typeof PlatformDescriptorSchema>;

export const PluginLedgerFileSchema = z.object({
  path: z.string().min(1),
  keysWritten: z.array(z.string().min(1)).default([]),
  bakPath: z.string().min(1).optional(),
});
export type PluginLedgerFile = z.infer<typeof PluginLedgerFileSchema>;

export const PluginLedgerSessionSourceSchema = z.object({
  platform: z.string().min(1),
  glob: z.string().min(1),
  format: z.string().min(1),
});
export type PluginLedgerSessionSource = z.infer<
  typeof PluginLedgerSessionSourceSchema
>;

export const PluginLedgerEntrySchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1).optional(),
  kind: PlatformInstallKindEnum.optional(),
  installedAt: z.string().datetime(),
  files: z.array(PluginLedgerFileSchema).default([]),
  skillsDirs: z.array(z.string().min(1)).default([]),
  sessionSources: z.array(PluginLedgerSessionSourceSchema).default([]),
});
export type PluginLedgerEntry = z.infer<typeof PluginLedgerEntrySchema>;

/**
 * Machine-local install ledger at ~/.kmind/plugins.json (not git-tracked).
 */
export const PluginLedgerSchema = z.object({
  version: z.literal('1'),
  installed: z.record(PluginLedgerEntrySchema).default({}),
});
export type PluginLedger = z.infer<typeof PluginLedgerSchema>;
