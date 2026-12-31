export {
  expandUserPath,
  kmindHomeDir,
  DEFAULT_PLATFORM_PROFILE,
  type HomedirOptions,
} from './paths.js';
export {
  builtinsDir,
  userPlatformsDir,
  loadPlatformRegistry,
  getPlatformDescriptor,
} from './registry.js';
export {
  detectPlatform,
  assertPlatformDetected,
  type DetectResult,
} from './detect.js';
export {
  mergePlatformMcpConfig,
  mergeCordisPatchConfig,
  removeMcpKeys,
  removeCordisPatchEntry,
  cordisPatchHasEntry,
  cordisLedgerKey,
  parseCordisLedgerKey,
  parseConfig,
  serializeConfig,
  resolveInstallTargets,
  tomlHasSection,
  tomlSectionText,
  KMIND_SERVER_KEY,
  type InstallTarget,
  type McpServerEntry,
  type MergeMcpOptions,
  type MergeMcpResult,
  type CordisEntry,
  type CordisServerConfig,
  type MergeCordisOptions,
  type MergeCordisResult,
} from './merge-config.js';
export {
  pluginLedgerPath,
  loadPluginLedger,
  savePluginLedger,
  upsertPluginLedgerEntry,
  removePluginLedgerEntry,
} from './ledger.js';
export {
  buildKmindMcpEntry,
  isKmindProjectLaunch,
  isKmindStdioEntryForCli,
  isMachineLocalKmindEntry,
  type BuildKmindMcpEntryOptions,
  type McpLaunchMode,
} from './mcp-entry.js';
export {
  CURSOR_VAULT_HOOK_COMMAND,
  CURSOR_VAULT_HOOK_FILENAME,
  CURSOR_VAULT_HOOK_MARKER,
  cursorVaultHookInstalled,
  cursorVaultHookPaths,
  cursorVaultHookTemplatePath,
  installCursorVaultHook,
  mergeCursorVaultHookConfig,
  removeCursorVaultHookConfig,
  uninstallCursorVaultHook,
  type CursorVaultHookOptions,
  type CursorVaultHookResult,
} from './cursor-hooks.js';
export {
  DSH_VAULT_PLUGIN_NAME,
  dshVaultPluginInstalled,
  hermesVaultPluginInstalled,
  installDshVaultPlugin,
  installHermesVaultPlugin,
  installQoderVaultHook,
  qoderVaultHookInstalled,
  uninstallDshVaultPlugin,
  uninstallHermesVaultPlugin,
  uninstallQoderVaultHook,
} from './session-vault.js';
export {
  installPlatform,
  type InstallPlatformOptions,
  type InstallPlatformResult,
} from './install.js';
export {
  uninstallPlatform,
  type UninstallPlatformOptions,
  type UninstallPlatformResult,
} from './uninstall.js';
export {
  doctorPlatform,
  doctorAllPlatforms,
  type DoctorCode,
  type DoctorCheck,
  type DoctorReport,
  type DoctorOptions,
} from './doctor.js';
export { listPlatforms, type PlatformListRow } from './list.js';
export {
  copyDir,
  listSkillNames,
  copySkillsToDir,
} from './skills-copy.js';
export {
  KMIND_SECTION_START,
  KMIND_SECTION_END,
  RULES_SECTION_LEDGER_KEY,
  upsertKmindSection,
  stripKmindSection,
} from './rules-section.js';
