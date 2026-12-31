export { createVault, type Vault } from './storage/vault.js';
export {
  resolveVaultRoot,
  resolvePersonalVaultRoot,
  defaultPersonalVaultPath,
  findProjectVault,
  projectVaultPath,
  PROJECT_VAULT_DIRNAME,
  type ResolveVaultRootOptions,
  type ResolvePersonalVaultOptions,
} from './storage/resolve-vault.js';

export { MarkdownStore, locationFromAsset, type KnowledgeLocation } from './storage/markdown-store.js';
export {
  SqliteStore,
  normalizeAnchorPath,
  type SearchQuery as StoreSearchQuery,
  type RankedAsset,
  type ChunkHit,
  type VectorRow,
  type RebuildResult,
  type AnchorRow,
  type EntityRow,
} from './storage/sqlite-store.js';
export { ensureVaultIndex } from './storage/ensure-index.js';
export { BlobStore } from './storage/blob-store.js';
export { FieldEncryption } from './storage/encryption.js';

export { loadOntology, saveOntology } from './ontology/ontology-loader.js';
export { DEFAULT_ONTOLOGY } from './ontology/default-ontology.js';
export {
  syncBuiltinOntology,
  type SyncOntologyResult,
} from './ontology/sync-builtin-classes.js';
export { OntologyRegistry } from './ontology/ontology-registry.js';
export {
  AssetTypeRegistry,
  createAssetTypeRegistry,
  type AssetTypeListItem,
} from './asset-types/registry.js';
export {
  loadAssetTypes,
  loadBuiltinAssetTypes,
  loadVaultAssetTypeOverlays,
} from './asset-types/loader.js';
export { mergeAssetTypeDef, mergeAssetTypeMaps } from './asset-types/merge.js';
export { BUILTIN_ASSET_TYPES } from './asset-types/builtins.js';
export {
  OntologyEvolver,
  EVOLVER_CONFIDENCE_THRESHOLD,
  EVOLVER_DEMOTE_PERIODS,
  type OntologyProposal,
} from './ontology/ontology-evolver.js';

export {
  createPipeline,
  isSessionCompileAllowed,
  type CompileOptions,
  type CompileResult,
  type CompilePipeline,
  type PipelineDeps,
} from './compiler/pipeline.js';
export {
  HeuristicClassifier,
  OllamaClassifier,
  type Classifier,
  type ClassificationResult,
  type RawCandidate,
} from './compiler/classifier.js';
export { LocalEmbedder, hashEmbed, type Embedder } from './compiler/embedder.js';
export { cosine, l2normalize } from './embedding/types.js';
export { NgramHashEmbedder, ngramHashEmbed } from './embedding/ngram-embedder.js';
export {
  OllamaEmbedder,
  OpenAiCompatibleEmbedder,
  type HttpEmbedderOptions,
} from './embedding/http-embedders.js';
export { TransformersEmbedder } from './embedding/transformers-embedder.js';
export {
  createEmbedder,
  defaultEmbedder,
  resolveVaultEmbedder,
  type EmbeddingConfig,
} from './embedding/resolve.js';
export {
  indexAssetVectors,
  backfillMissingVectors,
  type VectorIndexResult,
} from './embedding/index-vectors.js';
export {
  segmentText,
  toIndexText,
  queryTokens,
  buildFtsMatch,
  identifierParts,
  contentTokens,
} from './text/segment.js';
export { splitSections, contentHash, type BodySection } from './text/sections.js';
export {
  extractEntities,
  classifySpan,
  entityId,
  normalizeEntityName,
  type EntityKind,
  type ExtractedEntity,
} from './entity/extract.js';
export {
  extractCodeAnchors,
  readCodeAnchors,
  withCodeAnchorsMetadata,
  enrichAssetCodeAnchors,
  assetHasCodeAnchors,
} from './compiler/code-anchors.js';
export { sanitizeTitle } from './compiler/title.js';
export {
  assessCaptureQuality,
  hasCodeCitation,
  isOverviewTitle,
  type CaptureQualityResult,
  type CaptureQualityOptions,
} from './compiler/capture-quality.js';
export {
  normalizeApplicability,
  type ApplicabilityInput,
} from './compiler/applicability.js';
export {
  buildCaptureSuggestions,
  type CaptureSuggestInput,
  type CaptureSuggestDeps,
} from './compiler/capture-suggest.js';
export {
  getProblemStatus,
  type ProblemStatusReport,
  type ProblemResolutionStatus,
} from './query/problem-status.js';
export {
  assessProjectCoverage,
  assessOverviewChildrenDepth,
  type CoverageReport,
  type CoverageIssue,
  type CoverageOptions,
  type CoverageIssueCode,
  type CoverageMetrics,
  type CoverageBootstrapStats,
} from './query/coverage.js';
export {
  assessCoverageWithProtocol,
  attachProtocolToCoverage,
  resolveBootstrapStats,
  type CoverageWithProtocol,
} from './query/coverage-with-protocol.js';
export {
  buildKnowledgeQualityReport,
  type KnowledgeQualityReport,
  type QualityDimensionSlice,
} from './query/quality-dimensions.js';
export {
  inventoryProjectContent,
  loadFeatureTreeInventory,
  parseFeatureTreeInventory,
  applyContentInventory,
  buildRewritePacket,
  findNearDuplicate,
  duplicateCaptureReason,
  solvesLinkReason,
  type ContentInventory,
  type ContentGap,
  type RewritePacket,
} from './query/content-inventory.js';
export {
  collectWriteConflicts,
  finalizeWriteValue,
  isActionableVerification,
  scoreWriteValue,
  type WriteValueResult,
} from './compiler/write-value.js';
export {
  runContentEval,
  type ContentEvalReport,
} from './eval/content-eval.js';
export {
  buildProtocolReceipt,
  evaluateRecentRecall,
  readSearchQueryLogWindow,
  RECENT_RECALL_WINDOW_MS,
  type ProtocolReceipt,
  type ProtocolViolation,
  type RecentRecall,
} from './query/protocol-receipt.js';
export {
  assertProjectRecallGate,
  isAutoReviewPolicyDefined,
  buildRecallGateError,
} from './query/recall-gate.js';
export {
  inferCodeRootFromVault,
  anchorFileExists,
  resolveAnchorPathCandidates,
} from './query/anchor-fs.js';
export {
  listExpiredAssets,
  retireExpired,
  deprecateAllExpired,
  type RetireAction,
  type RetireExpiredResult,
  type ExpiredAssetBrief,
} from './lifecycle/retire-expired.js';
export {
  findDependents,
  isDependentRelation,
  DEPENDENT_RELATIONS,
  type DependentRef,
  type DependentRelation,
  type DependencyRelationRow,
  type DependencyStore,
} from './lifecycle/dependents.js';
export {
  isCurrent,
  isCurrentView,
  isVisibleAt,
  parseAsOf,
  retiredAtOf,
} from './lifecycle/freshness.js';
export {
  loadFreshnessRuntime,
  type FreshnessRuntime,
} from './lifecycle/freshness-runtime.js';
export { appendFreshnessAudit } from './observability/freshness-audit.js';
export {
  createCliCodegraphClient,
  symbolNameMatches,
  filePathMatches,
} from './codegraph/cli-client.js';
export type {
  CodegraphClient,
  CodegraphCaller,
  CodegraphSymbolMatch,
} from './codegraph/types.js';
export { enrichCoverageSymbols } from './codegraph/enrich-coverage.js';
export {
  buildAnchorImpact,
  findCoCiting,
} from './codegraph/anchor-impact.js';

export {
  createQueryEngine,
  type QueryEngine,
  type SearchQuery,
  type SearchResult,
  type SearchTrace,
} from './query/engine.js';
export {
  createScopedQueryEngine,
  fuseRrf,
  titleJaccard,
  type VaultHolder,
  type ScopedQueryEngineOptions,
  type SearchScope,
} from './query/multi-vault.js';
export type { VaultScopeLabel } from './query/types.js';
export {
  buildContextPack,
  type BuildContextPackOptions,
} from './query/context-pack.js';
export {
  enforcePackBudget,
  packSerializedChars,
  resolvePackMaxChars,
  DEFAULT_PACK_MAX_CHARS,
  PACK_BUDGET_MIN_CHARS,
  PACK_BUDGET_MAX_CHARS,
} from './query/pack-budget.js';
export { hybridSearch, rrfFuse, RRF_K, type RankedList } from './query/hybrid.js';
export {
  retrieve,
  expandAliases,
  defaultChannelWeights,
  type RetrieveQuery,
  type RetrieveResult,
  type ChannelWeights,
} from './query/retrieve.js';
export { queryIdentifiers } from './query/fulltext.js';
export {
  feedbackPrior,
  loadCardFeedback,
  loadRankerWeights,
  saveRankerIfImproved,
  mineSynonyms,
  expandWithSynonyms,
  loadSynonyms,
  saveSynonyms,
  trainChannelWeights,
  type CardFeedback,
} from './query/ranker.js';
export { suggestLinks, moduleOverview } from './query/link-suggest.js';
export {
  checkEdge,
  classLineage,
  isA,
  transitiveClosure,
  recordClassHit,
  classHitCounts,
} from './ontology/reason.js';
export { parseGraphQuery } from './query/graph-parser.js';
export {
  buildEgoGraph,
  filterEgoHealthIssues,
  EGO_DEFAULT_DEPTH,
  EGO_DEFAULT_NODE_CAP,
  EGO_MAX_DEPTH,
  type EgoGraph,
  type EgoLink,
  type EgoNode,
} from './query/ego.js';
export {
  buildGlobalGraph,
  GLOBAL_DEFAULT_NODE_CAP,
  GLOBAL_MAX_NODE_CAP,
  type GlobalGraph,
} from './query/global-graph.js';
export {
  buildFusedGlobalGraph,
  type BuildFusedGlobalGraphOptions,
  type FusedEgoLink,
  type FusedGlobalGraph,
  type FusedGlobalNode,
  type FusedGraphSource,
  type FusedVaultLabel,
} from './query/multi-vault-graph.js';

export { runHealthCheck, type HealthReport } from './health/checker.js';
export type { HealthIssue } from './health/rules/expiry.js';
export {
  collectAgentHealth,
  agentHealthFilePath,
  readAgentHealthFile,
  writeAgentHealthFile,
  clearAgentHealthFile,
  type AgentHealthCode,
  type AgentHealthIssue,
  type AgentHealthReport,
  type CollectAgentHealthOptions,
} from './health/agent-health.js';
export {
  Exporter,
  EXPORT_FORMAT_VERSION,
  initGitRepo,
  type ExportFilter,
  type ExportManifest,
  type ExportToGitOptions,
} from './migration/exporter.js';
export {
  Importer,
  type ImportOptions,
  type ImportResult,
  type ImportConflictPolicy,
} from './migration/importer.js';

export type {
  Adapter,
  McpConfigTemplate,
  LifecycleHookConfig,
} from './adapters/types.js';

export {
  expandUserPath,
  kmindHomeDir,
  builtinsDir,
  userPlatformsDir,
  loadPlatformRegistry,
  getPlatformDescriptor,
  detectPlatform,
  assertPlatformDetected,
  mergePlatformMcpConfig,
  removeMcpKeys,
  parseConfig,
  serializeConfig,
  resolveInstallTargets,
  tomlHasSection,
  KMIND_SERVER_KEY,
  pluginLedgerPath,  loadPluginLedger,
  savePluginLedger,
  upsertPluginLedgerEntry,
  removePluginLedgerEntry,
  buildKmindMcpEntry,
  isKmindProjectLaunch,
  isKmindStdioEntryForCli,
  isMachineLocalKmindEntry,
  installCursorVaultHook,
  uninstallCursorVaultHook,
  mergeCursorVaultHookConfig,
  removeCursorVaultHookConfig,
  cursorVaultHookInstalled,
  installPlatform,
  uninstallPlatform,
  doctorPlatform,
  doctorAllPlatforms,
  listPlatforms,
  copyDir,
  listSkillNames,
  copySkillsToDir,
  KMIND_SECTION_START,
  KMIND_SECTION_END,
  RULES_SECTION_LEDGER_KEY,
  upsertKmindSection,
  stripKmindSection,
  type HomedirOptions,
  type DetectResult,
  type InstallTarget,
  type McpServerEntry,
  type MergeMcpOptions,
  type MergeMcpResult,
  type BuildKmindMcpEntryOptions,
  type McpLaunchMode,
  type InstallPlatformOptions,
  type InstallPlatformResult,
  type CursorVaultHookOptions,
  type CursorVaultHookResult,
  type UninstallPlatformOptions,
  type UninstallPlatformResult,
  type DoctorCode,
  type DoctorCheck,
  type DoctorReport,
  type DoctorOptions,
  type PlatformListRow,
} from './platforms/index.js';

export {
  runIngest,
  ingestAllSessions,
  sessionIdFromPath,
  readSessionText,
  loadIngestState,
  saveIngestState,
  upsertIngestWatermark,
  getIngestWatermark,
  ingestStatePath,
  redactSecrets,
  summarizeRedactions,
  parseSessionByFormat,
  parsePlainJsonl,
  parseAcpJsonl,
  parseClaudeJsonl,
  parseCodexJsonl,
  parseDshJsonl,
  parseCursorChatsJson,
  evaluateSessionFilters,
  type IngestRunOptions,
  type IngestAllSessionsOptions,
  type IngestReport,
  type IngestItem,
  type IngestSkip,
  type IngestPolicy,
  type RedactResult,
  type RedactionCounts,
  type RedactionType,
  type ParseSessionOptions,
  type FilterOptions,
  type FilterResult,
} from './ingest/index.js';

export {
  parseCron,
  cronMatches,
  nextCron,
  minuteSlot,
  assertValidCron,
  type CronExpr,
  type CronField,
} from './schedule/cron.js';
export {
  runPlatformMaintenance,
  type MaintenanceDeps,
  type PlatformMaintenanceResult,
} from './schedule/maintenance.js';
export { loadScheduleConfig } from './schedule/config-migration.js';
export {
  loadScheduleState,
  saveScheduleState,
  markRunStart,
  markRunFinish,
  scheduleStatePath,
  schedulePidPath,
  ScheduleStateSchema,
  type ScheduleState,
  type AdapterRunState,
} from './schedule/state.js';
export {
  SCHEDULE_JOB_IDS,
  ScheduleRegistrySchema,
  ScheduleRegistryEntrySchema,
  scheduleRegistryDir,
  scheduleRegistryPath,
  daemonPidPath,
  daemonLogPath,
  loadScheduleRegistry,
  saveScheduleRegistry,
  installScheduleEntry,
  uninstallScheduleEntry,
  listScheduleRegistry,
  type ScheduleJobId,
  type ScheduleRegistry,
  type ScheduleRegistryEntry,
} from './schedule/registry.js';
export {
  evolutionQueuePath,
  loadEvolutionQueue,
  saveEvolutionQueue,
  runEvolutionScan,
  updateEvolutionTodoStatus,
  type EvolutionScanResult,
} from './schedule/evolution-queue.js';
export {
  runProjectOrganize,
  type OrganizeMode,
  type ProjectOrganizeDeps,
  type ProjectOrganizeOptions,
  type ProjectOrganizeReport,
} from './schedule/organize.js';

export {
  selectModules,
  matchCandidateType,
  loadBootstrapRules,
  matchPathGlob,
  groupModules,
  groupLabel,
  digTaskId,
  MAX_TASKS_PER_GROUP,
  buildBootstrapPlan,
  buildBootstrapPlanForVault,
  applyBootstrapPlanToFeatureTree,
  BOOTSTRAP_TREE_START,
  BOOTSTRAP_TREE_END,
  FEATURE_TREE_FILENAME,
  FEATURE_TREE_SHARD_DIRNAME,
  FEATURE_TREE_MAX_LINES,
  markFeatureTreeTaskDone,
  loadFeatureTreeText,
  loadFeatureTreeTextFromPath,
  shardFeatureTree,
  bootstrapProgressPath,
  loadBootstrapProgress,
  saveBootstrapProgress,
  hashBootstrapPlan,
  mergeProgressIntoPlan,
  upsertProgressTask,
  emptyBootstrapProgress,
  markBootstrapProgressTask,
  findDigTask,
  lookupDigTaskCandidateType,
  resolveBootstrapCandidateType,
  enrichSuggestedAnchors,
  extractExportNames,
  OllamaBootstrapLlm,
  modulesFromLlmGroups,
  buildDigPacket,
  resolveDigGroup,
  pickRecommendedNextGroup,
  summarizeDelegateGroups,
  type SelectModulesOptions,
  type SelectModulesResult,
  type TypeMatch,
  type ExistingAssetHint,
  type GroupModulesOptions,
  type BuildBootstrapPlanOptions,
  type VaultBootstrapPlanOptions,
  type ApplyFeatureTreeResult,
  type BootstrapLlmClient,
  type BuildDigPacketOptions,
  type DelegateGroupsSummary,
  type DelegateGroupSummaryRow,
  type MarkBootstrapProgressTaskInput,
  type MarkBootstrapProgressTaskResult,
} from './bootstrap/index.js';

export { createLogger } from './observability/logger.js';
export { DiagnosticCollector } from './observability/diagnostic-collector.js';
export { AuditLogger } from './observability/audit.js';
export {
  appendSearchQueryLog,
  getSearchQueryLog,
  listSearchQueryLogs,
  searchQueryLogPath,
  SEARCH_QUERY_LOG_DIRNAME,
  SEARCH_QUERY_LOG_HIT_CAP,
  SEARCH_QUERY_LOG_TOP_HITS,
  type SearchQueryLogAssembly,
  type SearchQueryLogEntry,
  type SearchQueryLogHit,
  type SearchQueryLogKind,
} from './observability/search-query-log.js';
export {
  assemblyFromPack,
  hitsFromPack,
  hitsFromSearchResults,
} from './query/query-log.js';
export { summarizeSearchQueryLogs } from './observability/recall-stats.js';
export {
  appendRecallFeedback,
  loadRecentRecallFeedback,
} from './observability/recall-feedback.js';
export {
  createCaptureProposal,
  loadCaptureProposal,
  commitCaptureProposal,
  captureProposalsDir,
  digestSuggestionIds,
  type ManualCaptureDeps,
  type CommitCaptureProposalResult,
} from './compiler/capture-propose.js';
export { traceLifecycle } from './observability/trace.js';

// ADR-005: LLM providers + evidence-grounded knowledge build.
export * from './llm/index.js';
export * from './knowledge-build/index.js';
export * from './eval/index.js';

// Personal experience library (global vault: language → industry → cards).
export {
  TAXONOMY_FILENAME,
  taxonomyPath,
  emptyTaxonomy,
  loadTaxonomy,
  saveTaxonomy,
  ensureTaxonomy,
  addLanguage,
  addIndustry,
  ensureLanguageIndustry,
} from './experience/taxonomy.js';
export {
  experienceCandidatesDir,
  createExperienceCandidate,
  loadExperienceCandidate,
  listExperienceCandidates,
  updateExperienceCandidate,
  saveCandidate,
  digestCandidateIds,
  type CreateExperienceCandidateInput,
} from './experience/candidates.js';
export {
  RECALL_GAP_THRESHOLD,
  maybeStageMissingContentCandidate,
  type RecallGapResult,
} from './experience/recall-gap.js';
export {
  experienceDigestsDir,
  buildExperienceDigest,
  loadExperienceDigest,
  renderExperienceDigestMarkdown,
} from './experience/digest.js';
export {
  capturePersonalExperience,
  type CapturePersonalExperienceInput,
  type CapturePersonalExperienceDeps,
  type CapturePersonalExperienceResult,
} from './experience/capture.js';
export {
  approveExperienceCandidate,
  rejectExperienceCandidate,
  mergeExperienceCandidate,
  deleteExperienceCandidate,
  deleteExperienceAsset,
} from './experience/review.js';
export {
  PERSONAL_GIT_ALLOWLIST,
  ensurePersonalGitIgnore,
  initPersonalGitSync,
  pushPersonalGitSync,
  pullPersonalGitSync,
  retryPersonalGitSync,
  personalGitSyncStatus,
  personalGitHistory,
  maybeAutoPushAfterReview,
} from './experience/sync.js';
export {
  loadPersonalSyncState,
  savePersonalSyncState,
  enqueueSyncAction,
  loadSyncQueue,
  personalSyncStatePath,
} from './experience/sync-state.js';
export { migratePersonalExperienceLayout } from './experience/migrate-layout.js';
export {
  collectGitChangeUnits,
  inferLanguage,
} from './experience/git-miner.js';
export {
  experienceMineCursorPath,
  loadExperienceMineCursor,
  saveExperienceMineCursor,
  lookbackSinceIso,
} from './experience/mine-cursor.js';
export {
  draftFromGitChangeUnit,
  isLowSignalMineUnit,
} from './experience/mine-draft.js';
export {
  PATTERN_TRANSFERABLE_TYPES,
  SCENARIO_INDEX_TYPES,
  LEAD_SUMMARY_MAX_CHARS,
  isPatternTransferableType,
  requiresScenarioSections,
  extractPatternSections,
  extractLeadSummary,
  extractCanonicalFields,
  assessLeadSummary,
  assessPatternContract,
  patternMetadataFromContent,
  buildPatternSearchBlob,
  classifyExperienceDraft,
  scenarioMatchBoost,
  titleMatchBoost,
} from './experience/pattern-contract.js';
export {
  reviewMinedDraft,
  reviewAutoDraft,
  isPendingMineDraft,
  isPendingAutoDraft,
  omitPendingMineDrafts,
  omitPendingAutoDrafts,
} from './experience/auto-review.js';
export {
  registerMineRepo,
  unregisterMineRepo,
  listMineRepos,
  discoverMineRepos,
  runExperienceMine,
  type ExperienceMineDeps,
  type RunExperienceMineOptions,
  type DiscoverMineReposOptions,
} from './experience/mine-run.js';
export {
  confirmExperienceDrafts,
  type ConfirmDraftsResult,
} from './experience/confirm-drafts.js';
