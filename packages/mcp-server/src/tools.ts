import { RecallCauseEnum, RelationTypeEnum } from '@kmind/shared';

export type ToolEffect = 'read' | 'write' | 'sensitive';

export interface McpToolDef {
  name: string;
  description: string;
  effect: ToolEffect;
  inputSchema: Record<string, unknown>;
}

/**
 * MCP tool registry with effect classification.
 */
export const MCP_TOOLS: McpToolDef[] = [
  {
    name: 'kmind_search',
    description:
      'Hybrid search over the local KMind knowledge base. Default results hide deprecated, expired, and superseded cards; pass includeStale or asOf to see them. Pass an asset id (k-YYYY-MM-DD-NNN or k-YYYY-MM-DD-NNN-<4hex>) for exact lookup, which still returns a stale card. Prefer project filter for curated recalls. Limit: local vault only.',
    effect: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        type: {
          type: 'string',
          description:
            'Asset type id (snake_case). Validated against vault registry; disabled types still match existing cards.',
        },
        project: { type: 'string' },
        limit: { type: 'number', default: 10 },
        includeStale: {
          type: 'boolean',
          description:
            'Include deprecated, expired, and superseded cards. Default false.',
        },
        asOf: {
          type: 'string',
          description:
            'ISO datetime. Return cards that were current at that time.',
        },
        scope: {
          type: 'string',
          enum: ['all', 'project', 'personal'],
          default: 'all',
          description:
            'Dual-vault recall: all=project+personal (default), or one vault only',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'kmind_vaults',
    description:
      'List project and personal vault paths and availability for dual-vault recall. Global MCP does not pin a vault: session roots, a platform hook/plugin that injects vaultPath, or a stdio cwd inside the project select the project vault. If locateMode is unresolved, call again with vaultPath set to the current workspace absolute path. Read-only.',
    effect: 'read',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'kmind_asset_types',
    description:
      'List asset type registry (ADR-001): enabled types with scaffold, guidance, requiredSections, rules, classifyPatterns. Call before capture when unsure which type/template to use. Pass includeDisabled=true to see disabled types (old cards remain readable).',
    effect: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        includeDisabled: {
          type: 'boolean',
          default: false,
          description: 'Include disabled types (not capturable)',
        },
        id: {
          type: 'string',
          description: 'Optional single type id to describe',
        },
      },
    },
  },
  {
    name: 'kmind_pack',
    description:
      'ADR-002 Context Pack: structured recall for Agents (focus card + ego neighborhood + code anchors + ADR-003 anchorImpact callers/co-cites + problem status). Prefer this over raw search when answering from the vault — returns cards, not LLM-synthesized answers. Pass id (k-…) or query. Response includes budget {maxChars, usedChars, truncated, truncatedSections, stopReason}: when over maxChars it drops neighborhood/related/alternatives before truncating focus body (focus is never dropped).',
    effect: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Exact asset id (k-YYYY-MM-DD-NNN or …-NNN-<4hex>). Wins over query.',
        },
        query: {
          type: 'string',
          description: 'Hybrid search query when id is omitted',
        },
        project: { type: 'string' },
        type: {
          type: 'string',
          description: 'Optional type filter for search resolution',
        },
        depth: {
          type: 'number',
          default: 1,
          maximum: 3,
          description: 'Ego neighborhood hop depth',
        },
        neighborCap: {
          type: 'number',
          default: 24,
          description: 'Max neighborhood nodes',
        },
        detail: {
          type: 'string',
          enum: ['brief', 'standard', 'full'],
          default: 'standard',
          description:
            'Progressive disclosure: brief (summary+applicability+nextQueries, no body/neighborhood) | standard | full (body up to 8000 chars, related summaries). Invalid values fall back to standard with a hint.',
        },
        maxChars: {
          type: 'number',
          description:
            'Total serialized pack char budget (clamped 200-200000; default by detail: brief 4000 / standard 12000 / full 48000). Invalid values fall back to the detail default with a hint.',
        },
        includeStale: {
          type: 'boolean',
          description: 'Keep stale cards when resolving by query. Exact id still returns the card.',
        },
        scope: {
          type: 'string',
          enum: ['all', 'project', 'personal'],
          default: 'all',
          description: 'Dual-vault recall scope (default all = project + personal)',
        },
        asOf: {
          type: 'string',
          description: 'ISO datetime historical view for focus selection.',
        },
        files: {
          type: 'array',
          items: { type: 'string' },
          description: 'Repo-relative files the task touches (max 20). Seeds anchor recall.',
        },
        symbols: {
          type: 'array',
          items: { type: 'string' },
          description: 'Symbols the task touches (max 20). Callers are added when Codegraph is available.',
        },
        diff: {
          type: 'string',
          description: 'Unified diff (max 20000 chars). Touched paths are treated as files.',
        },
        excludeIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Card ids already injected this session (max 40). Incremental pack skips them.',
        },
      },
    },
  },
  {
    name: 'kmind_get',
    description:
      'Fetch one knowledge asset by exact id (k-YYYY-MM-DD-NNN or …-NNN-<4hex>). Use instead of search when you already know the id.',
    effect: 'read',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
  },
  {
    name: 'kmind_related',
    description:
      'Find knowledge assets related via the graph. Scope: existing linked assets only; depth max 5.',
    effect: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        depth: { type: 'number', default: 1, maximum: 5 },
      },
      required: ['id'],
    },
  },
  {
    name: 'kmind_status',
    description:
      'Return vault health stats: asset count, last compile time, compile state. Read-only.',
    effect: 'read',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'kmind_recall_stats',
    description:
      'ADR-002 local recall observability: summarize audit/search-queries JSONL (search vs pack, emptyRate, top pack focusIds). Optional project + windowHours (1–168, default 24). Not cloud metrics; never writes knowledge.',
    effect: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string' },
        windowHours: {
          type: 'number',
          description: 'Lookback hours (1–168, default 24)',
        },
      },
    },
  },
  {
    name: 'kmind_recall_feedback',
    description:
      'ADR-002 local usefulness feedback for pack/search (write). Appends audit/recall-feedback JSONL only — never mutates knowledge Markdown. Pass useful=true|false; optional focusId, query, note, cause (failure attribution: missing_content | wrong_mapping | retrieval | not_applied | schema), project, applied (whether recall changed a decision/output), changedFiles, changedDecision.',
    effect: 'write',
    inputSchema: {
      type: 'object',
      properties: {
        useful: { type: 'boolean' },
        focusId: { type: 'string' },
        query: { type: 'string' },
        note: { type: 'string' },
        cause: {
          type: 'string',
          enum: RecallCauseEnum.options,
          description:
            'Failure attribution cause when useful=false: missing_content | wrong_mapping | retrieval | not_applied | schema',
        },
        project: { type: 'string' },
        applied: { type: 'boolean' },
        changedFiles: { type: 'array', items: { type: 'string' } },
        changedDecision: { type: 'string' },
      },
      required: ['useful'],
    },
  },
  {
    name: 'kmind_ontology_describe',
    description:
      'Describe ontology structure or a specific class. Read-only; does not mutate ontology.',
    effect: 'read',
    inputSchema: {
      type: 'object',
      properties: { class: { type: 'string' } },
    },
  },
  {
    name: 'kmind_problem_status',
    description:
      'Check whether a problem asset is open / addressed / verified via inbound solves + verifies edges.',
    effect: 'read',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
  },
  {
    name: 'kmind_coverage',
    description:
      'Assess whether a project/topic is dug deep vs catalog-only. complete=false on shallow hubs/children, duplicate overviews, missing anchors, type_mono, type_homogeneous, bootstrap_done_without_hub, broken_anchor_path, broken_anchor_symbol, or expired_asset. Returns metrics + quality (coverage/content/diversity scores), protocolViolation + recentRecall. For expired_asset use kmind_retire_expired. REQUIRED before claiming「知识已完整」; search hits alone ≠ complete.',
    effect: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        project: {
          type: 'string',
          description: 'Required project scope (e.g. meta-brain)',
        },
        topic: {
          type: 'string',
          description: 'Optional topic filter (e.g. 问数)',
        },
        hubId: {
          type: 'string',
          description: 'Optional overview id to score children against',
        },
      },
      required: ['project'],
    },
  },
  {
    name: 'kmind_bootstrap_preview',
    description:
      'ADR-004 knowledge-init plan (read): select→group→candidate types (+ optional LLM when configured). Returns BootstrapPlan. Does NOT write bodies or claim complete. Call first when「整理某系统」; then dig / delegate; coverage last.',
    effect: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        project: {
          type: 'string',
          description: 'Required project scope (not global)',
        },
        repoPath: {
          type: 'string',
          description:
            'Code repo root (default: parent of .kmind-knowledge or vault root)',
        },
      },
      required: ['project'],
    },
  },
  {
    name: 'kmind_bootstrap_status',
    description:
      'ADR-004 bootstrap dig progress (read): audit/bootstrap-progress.json for a project.',
    effect: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string' },
      },
      required: ['project'],
    },
  },
  {
    name: 'kmind_bootstrap_mark',
    description:
      'ADR-004 mark DigTask status in bootstrap progress (write). status=todo|capturing|done. Optional assetId when done. Does not capture knowledge.',
    effect: 'write',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string' },
        taskId: { type: 'string' },
        status: { type: 'string', description: 'todo | capturing | done' },
        assetId: { type: 'string' },
        repoPath: { type: 'string' },
      },
      required: ['project', 'taskId', 'status'],
    },
  },
  {
    name: 'kmind_bootstrap_delegate',
    description:
      'ADR-004 DigPacket for host-agent dig (read). Omit groupLabel to list groups; set groupLabel for one DigPacket (todo tasks). Not knowledge complete.',
    effect: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string' },
        groupLabel: { type: 'string' },
        repoPath: { type: 'string' },
      },
      required: ['project'],
    },
  },
  {
    name: 'kmind_retire_expired',
    description:
      'Retire expired knowledge cards (write). action=list|deprecate|supersede|refresh|deprecate-all. deprecate drops card from coverage; supersede requires by=<newId>; refresh clears or sets expiresAt. Prefer dryRun=true first. Closes expired_asset coverage gaps.',
    effect: 'write',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description: 'list | deprecate | supersede | refresh | deprecate-all',
        },
        id: { type: 'string', description: 'Target asset id' },
        by: { type: 'string', description: 'Replacement id when supersede' },
        project: {
          type: 'string',
          description: 'Project scope for list / deprecate-all',
        },
        expiresAt: {
          type: 'string',
          description: 'ISO datetime for refresh; omit to clear expiry',
        },
        dryRun: { type: 'boolean', default: false },
      },
      required: ['action'],
    },
  },
  {
    name: 'kmind_evolution_queue',
    description:
      'ADR-002 evolution todo queue (read): open coverage + lint + content items. Diagnosis only — never auto-captures. Pass packetId to fetch a read-only rewrite packet. Pass refresh=true to rescan first.',
    effect: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        refresh: {
          type: 'boolean',
          default: false,
          description: 'Run coverage+lint scan before returning',
        },
        includeClosed: {
          type: 'boolean',
          default: false,
          description: 'Include done/dismissed items',
        },
        limit: { type: 'number', default: 50 },
        project: {
          type: 'string',
          description: 'Optional project filter',
        },
        packetId: {
          type: 'string',
          description: 'When set, return the read-only rewrite packet for this todo id',
        },
      },
    },
  },
  {
    name: 'kmind_capture_suggest',
    description:
      'ADR-002 smart-write suggestions (read): duplicates, freshness (supersede suggestion, no auto write), type retype (do not default architecture_design), hub related, solves/verifies links, missing anchors, quality preview; proposedCapture includes guidance/scaffold. When the conclusion is closed, merge suggestion.apply into kmind_capture immediately. Does not write.',
    effect: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        content: { type: 'string' },
        title: { type: 'string' },
        project: { type: 'string' },
        type: { type: 'string' },
        related: { type: 'array', items: { type: 'string' } },
        links: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              relation: { type: 'string', enum: RelationTypeEnum.options },
            },
            required: ['id', 'relation'],
          },
        },
        anchors: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              file: { type: 'string' },
              symbol: { type: 'string' },
              kind: { type: 'string' },
              line: { type: 'number' },
            },
            required: ['file'],
          },
        },
      },
      required: ['content', 'project'],
    },
  },
  {
    name: 'kmind_capture_propose',
    description:
      'ADR-002 optional two-phase write (stage only): persist CaptureProposal under audit/proposals (no knowledge body written). Pass same fields as kmind_capture. Prefer when config.capture.twoPhase=true; direct kmind_capture still allowed.',
    effect: 'write',
    inputSchema: {
      type: 'object',
      properties: {
        content: { type: 'string' },
        type: { type: 'string' },
        project: { type: 'string' },
        title: { type: 'string' },
        anchors: { type: 'array', items: { type: 'object' } },
        related: { type: 'array', items: { type: 'string' } },
        links: { type: 'array', items: { type: 'object' } },
        bootstrapTask: { type: 'string' },
      },
      required: ['content', 'project'],
    },
  },
  {
    name: 'kmind_capture_commit',
    description:
      'ADR-002 commit a staged CaptureProposal by id (write). Runs the same capture path as kmind_capture; second commit on same id fails. Does not invent knowledge body.',
    effect: 'write',
    inputSchema: {
      type: 'object',
      properties: {
        proposalId: { type: 'string' },
      },
      required: ['proposalId'],
    },
  },
  {
    name: 'kmind_capture',
    description:
      'Capture knowledge (write). Depth is DEFAULT — do not wait for user to ask for detail. Prefer kmind_capture_suggest first; merge accepted apply fields here. New non-overview cards must start with a one-sentence conclusion, then type sections. Searchable types also need 适用场景+适用边界. Keep 实现方式+注意事项+红线 and code anchors for architecture/process. Incremental (project already has assets): MUST related/links to hub/neighbors. Overview: thin + related[] to non-shallow children. Success returns coverage + claimCompleteAllowed + protocolViolation + recentRecall — do not claim complete unless claimCompleteAllowed/coverage.complete=true (broken_anchor_path/expired_asset block; session_pollution/no_recent_recall warn only).',
    effect: 'write',
    inputSchema: {
      type: 'object',
      properties: {
        content: {
          type: 'string',
          description:
            'Deep single-topic body (not a TOC line). Start with a one-sentence conclusion, then 适用场景/适用边界 when the type is searchable, plus 实现方式/注意事项/红线 + ## 代码锚点. Split S0–S10 into per-stage cards.',
        },
        type: {
          type: 'string',
          description:
            'Asset type id (snake_case). Must be enabled in registry — call kmind_asset_types first. Custom types require explicit type.',
        },
        project: { type: 'string' },
        title: {
          type: 'string',
          description: 'Short clean title (one line, no markdown # headings).',
        },
        anchors: {
          type: 'array',
          description:
            'Required for architecture/process/tool when body lacks path+symbol: [{ file, symbol?, kind?, line?, projectPath? }]. Dig via Codegraph first.',
          items: {
            type: 'object',
            properties: {
              file: { type: 'string' },
              symbol: { type: 'string' },
              kind: { type: 'string' },
              line: { type: 'number' },
              projectPath: { type: 'string' },
            },
            required: ['file'],
          },
        },
        related: {
          type: 'array',
          description:
            'Soft related_to ids — overview hubs / series. Prefer typed `links` for solves/verifies.',
          items: { type: 'string' },
        },
        links: {
          type: 'array',
          description:
            'Typed edges: [{ id, relation }]. relation one of: solves | verifies | results_in | part_of | derives_from | supersedes | contradicts | related_to.',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              relation: { type: 'string', enum: RelationTypeEnum.options },
            },
            required: ['id', 'relation'],
          },
        },
        bootstrapTask: {
          type: 'string',
          description:
            'ADR-004 DigTask id: on successful capture, mark that task done in bootstrap progress (same as CLI --bootstrap-task). Does not auto-write knowledge body.',
        },
        incidentIds: {
          type: 'array',
          description:
            'Incident asset ids (k-YYYY-MM-DD-NNN). Each adds links { relation: derives_from } lesson → incident (deduplicated with links).',
          items: { type: 'string' },
        },
        appliesTo: {
          type: 'string',
          description:
            'Applicability paths (comma-separated) -> metadata.applicability.paths.',
        },
        versionRange: {
          type: 'string',
          description:
            'Applicability versions (comma-separated) -> metadata.applicability.versions.',
        },
        excluded: {
          type: 'string',
          description:
            'Excluded scopes (comma-separated) -> metadata.applicability.excluded.',
        },
        applicability: {
          type: 'object',
          description:
            'Structured applicability: { condition?, paths?, versions?, environments?, excluded? } -> metadata.applicability (soft gate; suppresses 适用边界 hint).',
        },
      },
      required: ['content'],
    },
  },
  {
    name: 'kmind_graph_query',
    description:
      'Run a Cypher-like graph query (sensitive). Supports MATCH/WHERE/RETURN/LIMIT only.',
    effect: 'sensitive',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
    },
  },
  {
    name: 'kmind_export',
    description:
      'Export the knowledge vault (sensitive). Formats: tar.gz or git directory layout. Optional project/type filters; git may initGit.',
    effect: 'sensitive',
    inputSchema: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: ['tar.gz', 'git'] },
        output: { type: 'string' },
        project: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional project filter',
        },
        type: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional knowledge type filter',
        },
        initGit: {
          type: 'boolean',
          description: 'When format=git, run git init + commit',
        },
      },
    },
  },
  {
    name: 'kmind_import',
    description:
      'Import vault from tar.gz or git directory (sensitive). Supports merge + conflict policy.',
    effect: 'sensitive',
    inputSchema: {
      type: 'object',
      properties: {
        input: { type: 'string', description: 'Archive path or git export dir' },
        format: { type: 'string', enum: ['tar.gz', 'git'] },
        merge: { type: 'boolean', default: false },
        conflict: {
          type: 'string',
          enum: ['skip', 'overwrite', 'rename'],
          default: 'skip',
        },
      },
      required: ['input'],
    },
  },
  {
    name: 'kmind_experience_taxonomy',
    description:
      'Personal experience taxonomy (language → industry). action=list|add-language|add-industry. Built-in industry `general`; users may add more.',
    effect: 'write',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'add-language', 'add-industry'],
        },
        language: { type: 'string' },
        industry: { type: 'string' },
        label: { type: 'string' },
      },
      required: ['action'],
    },
  },
  {
    name: 'kmind_experience_candidate',
    description:
      'Stage or list personal experience candidates (audit only; never auto-writes knowledge).',
    effect: 'write',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['create', 'list'] },
        content: { type: 'string' },
        title: { type: 'string' },
        type: { type: 'string' },
        language: { type: 'string' },
        industry: { type: 'string', default: 'general' },
        status: {
          type: 'string',
          enum: ['open', 'approved', 'rejected', 'merged'],
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'kmind_experience_review',
    description:
      'Approve/reject/merge personal experience candidates, or deprecate an asset. Writes knowledge only on approve/merge.',
    effect: 'write',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'approve',
            'reject',
            'merge',
            'delete-candidate',
            'delete-asset',
          ],
        },
        id: { type: 'string' },
        preferExistingId: { type: 'string' },
        notes: { type: 'string' },
      },
      required: ['action', 'id'],
    },
  },
  {
    name: 'kmind_experience_digest',
    description:
      'Build the daily personal experience digest (review entrypoint).',
    effect: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'YYYY-MM-DD UTC' },
      },
    },
  },
  {
    name: 'kmind_experience_sync',
    description:
      'Personal experience Git slave sync: status|push|pull|retry|history. init requires remote.',
    effect: 'sensitive',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'init', 'push', 'pull', 'retry', 'history'],
        },
        remote: { type: 'string' },
        branch: { type: 'string' },
        limit: { type: 'number' },
      },
      required: ['action'],
    },
  },
  {
    name: 'kmind_experience_capture',
    description:
      'Capture directly into the personal experience tree (project=personal, language/industry required). Prefer candidate→review for low-confidence items.',
    effect: 'write',
    inputSchema: {
      type: 'object',
      properties: {
        content: { type: 'string' },
        title: { type: 'string' },
        type: { type: 'string' },
        language: { type: 'string' },
        industry: { type: 'string', default: 'general' },
      },
      required: ['content', 'language'],
    },
  },
  {
    name: 'kmind_experience_mine',
    description:
      'Mine personal experience from registered local git repos (commit history + uncommitted diffs → draft cards). action=register|unregister|list|run.',
    effect: 'write',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['register', 'unregister', 'list', 'run'],
        },
        repo: { type: 'string', description: 'Local git root for register/unregister' },
        dryRun: { type: 'boolean' },
        includeWorkingTree: { type: 'boolean', default: true },
      },
      required: ['action'],
    },
  },
  {
    name: 'kmind_experience_confirm_drafts',
    description:
      'Publish draft personal experience cards (from mine) to reviewed, then optionally push git remote.',
    effect: 'write',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'YYYY-MM-DD UTC filter' },
        push: { type: 'boolean' },
      },
    },
  },
];

const VAULT_PATH_TOOLS = new Set([
  'kmind_search',
  'kmind_pack',
  'kmind_get',
  'kmind_related',
  'kmind_status',
  'kmind_coverage',
  'kmind_vaults',
  'kmind_capture_suggest',
  'kmind_capture_propose',
  'kmind_capture_commit',
  'kmind_capture',
]);

const VAULT_PATH_PROPERTY = {
  type: 'string',
  description:
    'Absolute project root, or that project\'s .kmind-knowledge directory. Required when the MCP session cannot auto-locate the project vault. An explicit path wins over session location. Personal-only calls (scope=personal or project=personal) may omit it.',
};

for (const tool of MCP_TOOLS) {
  if (!VAULT_PATH_TOOLS.has(tool.name)) continue;
  const schema = tool.inputSchema as {
    properties?: Record<string, unknown>;
  };
  schema.properties = {
    ...(schema.properties ?? {}),
    vaultPath: VAULT_PATH_PROPERTY,
  };
}
