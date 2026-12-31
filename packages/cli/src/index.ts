#!/usr/bin/env node
import { Command, Option } from 'commander';
import {
  KMindError,
  IngestSourceSchema,
  IngestPolicyEnum,
} from '@kmind/shared';
import { resolveContext } from './context.js';
import { fail } from './exit.js';
import { cmdInit } from './commands/init.js';
import { cmdSetup } from './commands/setup.js';
import { cmdStatus } from './commands/status.js';
import { cmdFeatureTreeEnsure } from './commands/feature-tree-cmd.js';
import { cmdCompile } from './commands/compile.js';
import { cmdSearch } from './commands/search.js';
import { cmdPack } from './commands/pack.js';

/** Commander repeatable option collector. */
function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}
import { cmdSuggestCapture } from './commands/suggest-capture.js';
import { cmdCapture } from './commands/capture.js';
import {
  cmdCaptureCommit,
  cmdCapturePropose,
} from './commands/capture-propose.js';
import { cmdLint } from './commands/lint.js';
import { cmdOntologySync } from './commands/ontology.js';
import { cmdExport } from './commands/export.js';
import { cmdImport } from './commands/import.js';
import { cmdMcpServe } from './commands/mcp-serve.js';
import { cmdAdaptersInstall, cmdAdaptersList } from './commands/adapters.js';
import {
  cmdPluginDoctor,
  cmdPluginInstall,
  cmdPluginList,
  cmdPluginUninstall,
} from './commands/plugin.js';
import { cmdSetupAgent } from './commands/setup-agent.js';
import { cmdSkillsInstall, cmdSkillsList } from './commands/skills.js';
import { cmdHook } from './commands/hook.js';
import { cmdReindex } from './commands/reindex.js';
import { cmdRankerSynonyms, cmdRankerTrain } from './commands/ranker.js';
import { cmdUi } from './commands/ui.js';
import { cmdPurgeSessions } from './commands/purge-sessions.js';
import { cmdExpiry } from './commands/expiry.js';
import { cmdCoverage } from './commands/coverage.js';
import { cmdInventory } from './commands/inventory.js';
import { cmdRecallStats } from './commands/recall-stats.js';
import { cmdDoctor, cmdDoctorAgent } from './commands/doctor.js';
import { cmdRecallFeedback } from './commands/recall-feedback.js';
import { cmdEvalContent, cmdEvalRun } from './commands/eval.js';
import {
  cmdBootstrapApplyTree,
  cmdBootstrapDelegate,
  cmdBootstrapMark,
  cmdBootstrapPreview,
  cmdBootstrapRun,
  cmdBootstrapStatus,
  cmdBootstrapSyncTree,
} from './commands/bootstrap.js';
import { cmdBootstrapWizard } from './commands/bootstrap-wizard.js';
import {
  cmdLlmSet,
  cmdLlmStatus,
  cmdLlmTest,
  llmOverridesFromFlags,
} from './commands/llm.js';
import {
  cmdLlmModelInteractive,
  cmdLlmProviderInteractive,
} from './commands/llm-interactive.js';
import {
  cmdScheduleList,
  cmdScheduleRegistryInstall,
  cmdScheduleRegistryList,
  cmdScheduleRegistryUninstall,
  cmdScheduleRun,
  cmdScheduleSet,
  cmdScheduleStart,
  cmdScheduleStatus,
  cmdScheduleStop,
  cmdScheduleUnset,
} from './commands/schedule.js';
import {
  cmdDaemonInstall,
  cmdDaemonStart,
  cmdDaemonStatus,
  cmdDaemonStop,
  cmdDaemonUninstall,
} from './commands/daemon.js';
import { cmdIngest } from './commands/ingest.js';
import { cmdTraceDsh } from './commands/trace-dsh.js';
import {
  cmdEvolutionAck,
  cmdEvolutionPacket,
  cmdEvolutionScan,
  cmdEvolutionStatus,
} from './commands/evolution.js';
import {
  cmdExperienceCapture,
  cmdExperienceCandidateCreate,
  cmdExperienceCandidateList,
  cmdExperienceConfirmDrafts,
  cmdExperienceDigest,
  cmdExperienceInit,
  cmdExperienceMigrateLayout,
  cmdExperienceMine,
  cmdExperienceMineDiscover,
  cmdExperienceReview,
  cmdExperienceSync,
  cmdExperienceTaxonomy,
  cmdExperienceWhere,
  resolveExperienceContext,
} from './commands/experience.js';
import * as readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

const program = new Command();

program
  .name('kmind')
  .description('Local-first knowledge management for AI coding terminals')
  .version('0.1.0')
  .option('--json', 'Machine-readable JSON output', false)
  .option('--vault <path>', 'Vault root path');

program
  .command('init')
  .description('Initialize a KMind vault')
  .option(
    '--project',
    'Create .kmind-knowledge/ in the git repo (team share) + FEATURE_TREE + AGENTS + hooks',
    false,
  )
  .option(
    '--no-link-experience',
    'Do not register this repo in personal vault experience.mine.repos',
    false,
  )
  .option(
    '--organize <mode>',
    'Project vault organize.mode: off | proposals | auto',
  )
  .action(async (cmdOpts: {
    project?: boolean;
    linkExperience?: boolean;
    organize?: string;
  }) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await resolveContext({
        vault: opts.vault,
        json: opts.json,
        allowMissing: true,
      });
      const organizeMode = parseOrganizeInitMode(cmdOpts.organize);
      await cmdInit(ctx, {
        project: cmdOpts.project,
        linkExperience: cmdOpts.linkExperience !== false,
        ...(organizeMode ? { organizeMode } : {}),
      });
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

const setupCmd = program
  .command('setup')
  .description(
    'One-shot setup: init vault + install MCP/skills (git repo → project vault)',
  )
  .option(
    '--project',
    'Force project vault (.kmind-knowledge/) even outside auto-detect',
    false,
  )
  .option('--personal', 'Force personal vault (~/.kmind)', false)
  .option(
    '--adapter <id>',
    'Adapter to install (repeatable; default: cursor)',
    (value: string, prev: string[]) => {
      prev.push(value);
      return prev;
    },
    [] as string[],
  )
  .action(
    async (cmdOpts: {
      project?: boolean;
      personal?: boolean;
      adapter?: string[];
    }) => {
      const opts = program.opts<{ json?: boolean; vault?: string }>();
      try {
        const ctx = await resolveContext({
          vault: opts.vault,
          json: opts.json,
          allowMissing: true,
        });
        await cmdSetup(ctx, {
          project: cmdOpts.project,
          personal: cmdOpts.personal,
          adapters: cmdOpts.adapter,
          vault: opts.vault,
        });
        ctx.store.close();
      } catch (err) {
        fail(err, opts.json);
      }
    },
  );

setupCmd
  .command('agent')
  .description(
    'Install MCP config + skills + AGENTS/CLAUDE protocol section for coding agents ' +
      '(trae | cursor | qoder | claude-code | codex | kiro | …)',
  )
  .argument('[ids...]', 'One or more platform ids')
  .option('--all', 'Set up every detected platform', false)
  .option('--dry-run', 'Report actions without writing files', false)
  .option(
    '--project-path <dir>',
    'Repo root for project-level MCP config + rules (default: cwd)',
  )
  .option('--no-roundtrip', 'Skip the stdio MCP round-trip self check')
  .action(
    async (
      ids: string[],
      cmdOpts: {
        all?: boolean;
        dryRun?: boolean;
        projectPath?: string;
        roundtrip?: boolean;
      },
    ) => {
      const opts = program.opts<{ json?: boolean; vault?: string }>();
      try {
        const ctx = await withVaultOrPrompt(opts);
        await cmdSetupAgent(ctx, {
          ids,
          all: cmdOpts.all,
          dryRun: cmdOpts.dryRun,
          projectPath: cmdOpts.projectPath,
          noRoundtrip: cmdOpts.roundtrip === false,
        });
        ctx.store.close();
      } catch (err) {
        fail(err, opts.json);
      }
    },
  );

program
  .command('status')
  .description(
    'One-glance readiness: vault, MCP pin, daemons, and next step',
  )
  .option('--host <host>', 'MCP HTTP host to probe', '127.0.0.1')
  .option('--port <n>', 'MCP HTTP port to probe', String(7822))
  .action(async (cmdOpts: { host?: string; port?: string }) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      await cmdStatus({
        vault: opts.vault,
        json: opts.json,
        host: cmdOpts.host,
        port: Number(cmdOpts.port),
      });
    } catch (err) {
      fail(err, opts.json);
    }
  });

const featureTreeCmd = program
  .command('feature-tree')
  .description('Project FEATURE_TREE.md helpers');

featureTreeCmd
  .command('ensure')
  .description(
    'Ensure vault FEATURE_TREE.md exists (create or refresh guide block)',
  )
  .action(async () => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await resolveContext({
        vault: opts.vault,
        json: opts.json,
        allowMissing: true,
      });
      await cmdFeatureTreeEnsure(ctx);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

const bootstrapCmd = program
  .command('bootstrap')
  .description(
    'Knowledge-init: deterministic plan by default (ADR-004); --write runs LLM dig + capture (ADR-005)',
  );

bootstrapCmd
  .command('wizard')
  .description(
    '交互式项目知识库初始化：project → LLM → autoReview → 可选写入（推荐入口）',
  )
  .option('--project <name>', 'Project name (skip prompt)')
  .option('--repo <path>', 'Code repo root (default: cwd)')
  .action(async (cmdOpts: { project?: string; repo?: string }) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      const result = await cmdBootstrapWizard(ctx, {
        project: cmdOpts.project,
        repo: cmdOpts.repo,
      });
      if (!result.ran && result.skippedReason === 'no-wizard') {
        fail(
          new KMindError(
            'bootstrap wizard 需要交互式 TTY；CI 请用 bootstrap run --write',
            {
              category: 'CONFIG_ERROR',
              severity: 'low',
              retryable: true,
              suggestion:
                'kmind bootstrap run --project <name> --repo . --write',
            },
          ),
          opts.json,
        );
      }
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

bootstrapCmd
  .command('run')
  .description(
    'One-shot init: vault files → reindex → plan → FEATURE_TREE → coverage；--write 额外执行 LLM 扫描、质量闸门与写入知识库',
  )
  .requiredOption('--project <name>', 'Project name (required, not global)')
  .option('--repo <path>', 'Code repo root (default: vault code root)')
  .option('--no-tree', 'Skip writing FEATURE_TREE bootstrap rows')
  .option('--no-reindex', 'Skip rebuilding the sqlite index')
  .option('--topic <t>', 'Topic filter for the coverage summary')
  .option('--write', 'ADR-005: LLM dig + quality gate + capture knowledge bodies', false)
  .option('--dry-run', 'Dig and quality-check with the LLM, but write nothing', false)
  .option('--group <label>', 'Only dig this DigGroup label')
  .option('--max-tasks <n>', 'Cap tasks in this run')
  .option('--max-cards <n>', 'Cards requested per task (1-4, default 2)')
  .option('--min-confidence <n>', 'Skip cards below this confidence (0-1, default 0.55)')
  .option('--no-repair', 'Disable the one-shot LLM repair attempt')
  .option('--provider <p>', 'LLM provider: ollama | openai | openai-compatible | anthropic | azure-openai')
  .option('--model <m>', 'LLM model id (overrides config)')
  .option('--base-url <url>', 'Custom OpenAI-format endpoint, e.g. https://gateway/v1 (overrides config)')
  .option('--api-key-env <name>', 'Env var holding the API key (never persisted)')
  .action(
    async (cmdOpts: {
      project: string;
      repo?: string;
      tree?: boolean;
      reindex?: boolean;
      topic?: string;
      write?: boolean;
      dryRun?: boolean;
      group?: string;
      maxTasks?: string;
      maxCards?: string;
      minConfidence?: string;
      repair?: boolean;
      provider?: string;
      model?: string;
      baseUrl?: string;
      apiKeyEnv?: string;
    }) => {
      const opts = program.opts<{ json?: boolean; vault?: string }>();
      try {
        const ctx = await withVaultOrPrompt(opts);
        await cmdBootstrapRun(ctx, {
          project: cmdOpts.project,
          repo: cmdOpts.repo,
          tree: cmdOpts.tree,
          reindex: cmdOpts.reindex,
          topic: cmdOpts.topic,
          write: cmdOpts.write,
          dryRun: cmdOpts.dryRun,
          group: cmdOpts.group,
          maxTasks: toNumeric(cmdOpts.maxTasks),
          maxCardsPerTask: toNumeric(cmdOpts.maxCards),
          minConfidence: toNumeric(cmdOpts.minConfidence),
          repair: cmdOpts.repair,
          provider: cmdOpts.provider,
          model: cmdOpts.model,
          baseUrl: cmdOpts.baseUrl,
          apiKeyEnv: cmdOpts.apiKeyEnv,
        });
        ctx.store.close();
      } catch (err) {
        fail(err, opts.json);
      }
    },
  );

bootstrapCmd
  .command('preview')
  .description('Preview DigGroup/DigTask plan for a repo (read-only)')
  .requiredOption('--project <name>', 'Project name (required, not global)')
  .option('--repo <path>', 'Code repo root (default: vault code root)')
  .action(async (cmdOpts: { project: string; repo?: string }) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdBootstrapPreview(ctx, {
        project: cmdOpts.project,
        repo: cmdOpts.repo,
      });
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

bootstrapCmd
  .command('apply-tree')
  .description(
    'Write bootstrap dig rows into FEATURE_TREE.md (todo checklist; no capture)',
  )
  .requiredOption('--project <name>', 'Project name (required, not global)')
  .option('--repo <path>', 'Code repo root (default: vault code root)')
  .action(async (cmdOpts: { project: string; repo?: string }) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdBootstrapApplyTree(ctx, {
        project: cmdOpts.project,
        repo: cmdOpts.repo,
      });
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

bootstrapCmd
  .command('sync-tree')
  .description(
    'Re-apply FEATURE_TREE bootstrap section with progress-merged statuses',
  )
  .requiredOption('--project <name>', 'Project name (required, not global)')
  .option('--repo <path>', 'Code repo root (default: vault code root)')
  .action(async (cmdOpts: { project: string; repo?: string }) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdBootstrapSyncTree(ctx, {
        project: cmdOpts.project,
        repo: cmdOpts.repo,
      });
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

bootstrapCmd
  .command('status')
  .description('Show persisted bootstrap dig progress (audit/)')
  .requiredOption('--project <name>', 'Project name (required, not global)')
  .action(async (cmdOpts: { project: string }) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdBootstrapStatus(ctx, { project: cmdOpts.project });
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

bootstrapCmd
  .command('mark')
  .description('Mark a DigTask status in bootstrap progress (no capture)')
  .requiredOption('--project <name>', 'Project name')
  .requiredOption('--task <id>', 'DigTask id (e.g. dig-packages-core-storage)')
  .requiredOption('--status <s>', 'todo | capturing | done')
  .option('--asset <id>', 'Asset id when marking done')
  .option('--repo <path>', 'Code repo root')
  .action(
    async (cmdOpts: {
      project: string;
      task: string;
      status: string;
      asset?: string;
      repo?: string;
    }) => {
      const opts = program.opts<{ json?: boolean; vault?: string }>();
      try {
        const ctx = await withVaultOrPrompt(opts);
        await cmdBootstrapMark(ctx, cmdOpts);
        ctx.store.close();
      } catch (err) {
        fail(err, opts.json);
      }
    },
  );

bootstrapCmd
  .command('delegate')
  .description(
    'Emit DigPacket for host-agent dig (list groups or --group packet)',
  )
  .requiredOption('--project <name>', 'Project name')
  .option('--group <label>', 'DigGroup label for a DigPacket')
  .option('--repo <path>', 'Code repo root')
  .action(
    async (cmdOpts: { project: string; group?: string; repo?: string }) => {
      const opts = program.opts<{ json?: boolean; vault?: string }>();
      try {
        const ctx = await withVaultOrPrompt(opts);
        await cmdBootstrapDelegate(ctx, cmdOpts);
        ctx.store.close();
      } catch (err) {
        fail(err, opts.json);
      }
    },
  );

program
  .command('compile')
  .description('Compile raw sessions into knowledge assets')
  .option('--incremental', 'Skip unchanged raw files', true)
  .option('--no-incremental', 'Force process all raw files')
  .option('--project <name>', 'Project name')
  .option('--force', 'Ignore hashes and force recompile', false)
  .action(async (cmdOpts) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdCompile(ctx, cmdOpts);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

program
  .command('search')
  .description(
    'Hybrid search (project+personal by default). Hides deprecated/expired/superseded unless --include-stale',
  )
  .argument('<query>', 'Search query')
  .option('--type <t>', 'Knowledge type filter')
  .option('--limit <n>', 'Max results', '10')
  .option('--project <name>', 'Project filter (project vault only)')
  .option('--scope <s>', 'all | project | personal (default: config.search.scope or all)')
  .option('--no-experience', 'Do not consult personal experience vault')
  .option('--include-stale', 'Include deprecated, expired, and superseded cards')
  .option('--as-of <iso>', 'Historical view at an ISO datetime')
  .action(async (query, cmdOpts) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdSearch(ctx, query, {
        type: cmdOpts.type,
        limit: Number(cmdOpts.limit),
        project: cmdOpts.project,
        includeStale: Boolean(cmdOpts.includeStale),
        asOf: cmdOpts.asOf,
        scope: cmdOpts.scope,
        noExperience: Boolean(cmdOpts.noExperience),
        vault: opts.vault,
      });
      ctx.store.close();
      // scoped engines open extra stores; GC on process exit is fine for CLI
    } catch (err) {
      fail(err, opts.json);
    }
  });

program
  .command('pack')
  .description(
    'Context Pack: focus + neighborhood + anchors (ADR-002). Default dual-vault (project+personal)',
  )
  .argument('[query]', 'Search query (optional if --id)')
  .option('--id <id>', 'Exact asset id (k-YYYY-MM-DD-NNN)')
  .option('--type <t>', 'Type filter when resolving via search')
  .option('--project <name>', 'Project filter (project vault only)')
  .option('--scope <s>', 'all | project | personal (default: config.search.scope or all)')
  .option('--no-experience', 'Do not consult personal experience vault')
  .option('--depth <n>', 'Ego hop depth (1-3)', '1')
  .option('--neighbor-cap <n>', 'Max neighborhood nodes', '24')
  .option(
    '--detail <tier>',
    'Progressive disclosure: brief | standard | full',
    'standard',
  )
  .option(
    '--max-chars <n>',
    'Total serialized pack char budget (default by detail: brief 4000, standard 12000, full 48000)',
  )
  .option('--include-stale', 'Keep stale cards when resolving by query')
  .option('--as-of <iso>', 'Historical view at an ISO datetime')
  .option('--file <path>', 'Repo file the task touches (repeatable)', collect, [])
  .option('--symbol <name>', 'Symbol the task touches (repeatable)', collect, [])
  .option('--diff <text>', 'Unified diff; touched paths seed anchor recall')
  .action(async (query, cmdOpts) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdPack(ctx, {
        id: cmdOpts.id,
        query: query || undefined,
        type: cmdOpts.type,
        project: cmdOpts.project,
        depth: Number(cmdOpts.depth),
        neighborCap: Number(cmdOpts.neighborCap),
        detail: cmdOpts.detail,
        maxChars: cmdOpts.maxChars,
        includeStale: Boolean(cmdOpts.includeStale),
        asOf: cmdOpts.asOf,
        files: cmdOpts.file,
        symbols: cmdOpts.symbol,
        diff: cmdOpts.diff,
        scope: cmdOpts.scope,
        noExperience: Boolean(cmdOpts.noExperience),
        vault: opts.vault,
      });
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

program
  .command('suggest-capture')
  .description(
    'Smart-write suggestions without writing (ADR-002), including freshness supersede hints; confirm then kmind capture',
  )
  .argument('<content>', 'Draft content to analyze')
  .option('--type <t>', 'Knowledge type hint')
  .option('--title <title>', 'Title')
  .option('--project <name>', 'Project')
  .option(
    '--anchors <json>',
    'Code anchors JSON array, e.g. \'[{"file":"a.ts","symbol":"foo"}]\'',
  )
  .option(
    '--related <ids>',
    'Comma-separated related asset ids (k-YYYY-MM-DD-NNN)',
  )
  .option(
    '--links <json>',
    'Typed links JSON, e.g. \'[{"id":"k-…-001","relation":"solves"}]\'',
  )
  .action(async (content, cmdOpts) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdSuggestCapture(ctx, content, cmdOpts);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

program
  .command('capture')
  .description('Manually capture knowledge')
  .argument('<content>', 'Content to capture')
  .option('--type <t>', 'Knowledge type')
  .option('--title <title>', 'Title')
  .option('--project <name>', 'Project')
  .option(
    '--anchors <json>',
    'Code anchors JSON array, e.g. \'[{"file":"a.ts","symbol":"foo"}]\'',
  )
  .option(
    '--related <ids>',
    'Comma-separated related asset ids (k-YYYY-MM-DD-NNN)',
  )
  .option(
    '--links <json>',
    'Typed links JSON, e.g. \'[{"id":"k-…-001","relation":"solves"}]\'',
  )
  .option(
    '--incident <ids>',
    'Comma-separated incident asset ids -> links derives_from (lesson → incident)',
  )
  .option(
    '--bootstrap-task <id>',
    'After successful capture, mark DigTask done in bootstrap progress',
  )
  .option(
    '--applies-to <paths>',
    'Comma-separated paths -> metadata.applicability.paths',
  )
  .option(
    '--version-range <versions>',
    'Comma-separated versions -> metadata.applicability.versions',
  )
  .option(
    '--excluded <scopes>',
    'Comma-separated excluded scopes -> metadata.applicability.excluded',
  )
  .option(
    '--applicability <json>',
    'Full applicability JSON {condition,paths,versions,environments,excluded}',
  )
  .action(async (content, cmdOpts) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdCapture(ctx, content, cmdOpts);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

program
  .command('capture-propose')
  .description(
    'ADR-002 stage capture proposal under audit/ (no knowledge write)',
  )
  .argument('<content>', 'Content to stage')
  .option('--type <t>', 'Knowledge type')
  .option('--title <title>', 'Title')
  .requiredOption('--project <name>', 'Project')
  .option(
    '--anchors <json>',
    'Code anchors JSON array, e.g. \'[{"file":"a.ts","symbol":"foo"}]\'',
  )
  .option('--related <ids>', 'Comma-separated related asset ids (k-YYYY-MM-DD-NNN)')
  .option(
    '--links <json>',
    'Typed links JSON, e.g. \'[{"id":"k-…-001","relation":"solves"}]\'',
  )
  .option('--bootstrap-task <id>', 'DigTask id to mark on later commit')
  .action(async (content, cmdOpts) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdCapturePropose(ctx, content, cmdOpts);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

program
  .command('capture-commit')
  .description('ADR-002 commit a staged capture proposal by id')
  .argument('<proposalId>', 'Proposal id from capture-propose')
  .action(async (proposalId: string) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdCaptureCommit(ctx, proposalId);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

program
  .command('purge-sessions')
  .description(
    'Remove session-derived knowledge assets (keep manual captures and raw/)',
  )
  .option('--dry-run', 'Report matches without deleting', false)
  .action(async (cmdOpts) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdPurgeSessions(ctx, { dryRun: Boolean(cmdOpts.dryRun) });
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

program
  .command('expiry')
  .description(
    'Retire expired knowledge cards: list | deprecate | supersede | refresh | deprecate-all',
  )
  .argument(
    '<action>',
    'list | deprecate | supersede | refresh | deprecate-all',
  )
  .option('--id <assetId>', 'Target expired asset id')
  .option('--by <assetId>', 'Replacement asset id (supersede)')
  .option('--project <name>', 'Project scope (list / deprecate-all)')
  .option('--expires-at <iso>', 'New expiresAt for refresh (omit to clear)')
  .option('--dry-run', 'Report without writing', false)
  .action(async (action, cmdOpts) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdExpiry(ctx, {
        action: String(action),
        id: cmdOpts.id,
        by: cmdOpts.by,
        project: cmdOpts.project,
        expiresAt: cmdOpts.expiresAt,
        dryRun: Boolean(cmdOpts.dryRun),
      });
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

program
  .command('lint')
  .description('Run health checks')
  .action(async () => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdLint(ctx);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

program
  .command('ontology')
  .description('Vault ontology: sync builtin classes / type values (idempotent)')
  .argument('<action>', 'sync')
  .action(async (action) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      if (String(action) !== 'sync') {
        throw new KMindError('Unknown ontology action', {
          category: 'CONFIG_ERROR',
          severity: 'medium',
          retryable: false,
          suggestion: 'Use `kmind ontology sync`',
        });
      }
      const ctx = await withVaultOrPrompt(opts);
      await cmdOntologySync(ctx);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

for (const name of ['coverage', 'quality'] as const) {
  program
    .command(name)
    .description(
      name === 'quality'
        ? 'Knowledge quality scores (coverage/content/diversity/answerability/usefulness); same as coverage + quality block'
        : 'Assess whether a project/topic is dug deep (not catalog-only). Do not claim complete unless complete=true',
    )
    .requiredOption('--project <name>', 'Project scope')
    .option('--topic <t>', 'Topic filter (e.g. 问数)')
    .option('--hub-id <id>', 'Overview asset id to score')
    .action(async (cmdOpts) => {
      const opts = program.opts<{ json?: boolean; vault?: string }>();
      try {
        const ctx = await withVaultOrPrompt(opts);
        await cmdCoverage(ctx, {
          project: cmdOpts.project,
          topic: cmdOpts.topic,
          hubId: cmdOpts.hubId,
        });
        ctx.store.close();
      } catch (err) {
        fail(err, opts.json);
      }
    });
}

program
  .command('inventory')
  .description(
    'Read-only content inventory: contract gaps, duplicates, case breaks, feature-tree questions',
  )
  .requiredOption('--project <name>', 'Project scope')
  .action(async (cmdOpts: { project: string }) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdInventory(ctx, { project: cmdOpts.project });
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

program
  .command('recall-stats')
  .description(
    'ADR-002 local recall stats from audit/search-queries (emptyRate, pack vs search)',
  )
  .option('--project <name>', 'Optional project filter')
  .option('--window-hours <n>', 'Lookback hours (1–168)', '24')
  .option('--report', 'Render P1-6 value report (dup rate, empty-query gaps)', false)
  .action(
    async (cmdOpts: {
      project?: string;
      windowHours?: string;
      report?: boolean;
    }) => {
      const opts = program.opts<{ json?: boolean; vault?: string }>();
      try {
        const ctx = await withVaultOrPrompt(opts);
        await cmdRecallStats(ctx, {
          project: cmdOpts.project,
          windowHours: Number(cmdOpts.windowHours),
          report: cmdOpts.report,
        });
        ctx.store.close();
      } catch (err) {
        fail(err, opts.json);
      }
    },
  );

program
  .command('doctor')
  .description(
    'Dual-vault readiness: personal vault, mine repos, schedules, daemon, recall, evolution open',
  )
  .option('--agent', 'One-shot Agent diagnosis (PATH, project MCP, locator, index)')
  .option('--platform <id>', 'Platform id for --agent diagnosis')
  .option('--write-health', 'Write or clear .kmind-knowledge/run/agent-health.json after --agent')
  .action(async (cmdOpts: { agent?: boolean; platform?: string; writeHealth?: boolean }) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      if (cmdOpts.agent) {
        await cmdDoctorAgent({
          json: opts.json,
          platform: cmdOpts.platform ?? 'cursor',
          writeHealth: cmdOpts.writeHealth,
        });
        return;
      }
      const ctx = await resolveContext({ vault: opts.vault, json: opts.json });
      await cmdDoctor(ctx);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

program
  .command('recall-feedback')
  .description(
    'Record local pack/search usefulness feedback (audit JSONL only; never writes knowledge)',
  )
  .requiredOption('--useful <bool>', 'true|false')
  .option('--focus-id <id>', 'Pack focus asset id')
  .option('--query <q>', 'Original query string')
  .option('--note <text>', 'Optional short note')
  .option(
    '--cause <cause>',
    'Attribution cause: missing_content | wrong_mapping | retrieval | not_applied | schema',
  )
  .option('--project <name>', 'Project scope for attribution grouping')
  .option('--applied <bool>', 'true|false — whether recall changed a decision/output')
  .option('--changed <paths>', 'Comma-separated changed files')
  .option('--decision <text>', 'Short description of the decision changed')
  .action(
    async (cmdOpts: {
      useful: string;
      focusId?: string;
      query?: string;
      note?: string;
      cause?: string;
      project?: string;
      applied?: string;
      changed?: string;
      decision?: string;
    }) => {
      const opts = program.opts<{ json?: boolean; vault?: string }>();
      const usefulRaw = String(cmdOpts.useful).trim().toLowerCase();
      if (usefulRaw !== 'true' && usefulRaw !== 'false') {
        fail(new Error('--useful must be true|false'), opts.json);
      }
      let applied: boolean | undefined;
      if (cmdOpts.applied !== undefined) {
        const appliedRaw = String(cmdOpts.applied).trim().toLowerCase();
        if (appliedRaw !== 'true' && appliedRaw !== 'false') {
          fail(new Error('--applied must be true|false'), opts.json);
        }
        applied = appliedRaw === 'true';
      }
      const changed = (cmdOpts.changed ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      try {
        const ctx = await withVaultOrPrompt(opts);
        await cmdRecallFeedback(ctx, {
          useful: usefulRaw === 'true',
          focusId: cmdOpts.focusId,
          query: cmdOpts.query,
          note: cmdOpts.note,
          cause: cmdOpts.cause,
          project: cmdOpts.project,
          applied,
          changed,
          decision: cmdOpts.decision,
        });
        ctx.store.close();
      } catch (err) {
        fail(err, opts.json);
      }
    },
  );

program
  .command('export')
  .description('Export vault')
  .requiredOption('--output <path>', 'Output path')
  .option('--format <fmt>', 'tar.gz or git', 'tar.gz')
  .option('--project <names...>', 'Filter by project (repeatable / comma)')
  .option('--type <types...>', 'Filter by knowledge type')
  .option('--init-git', 'When format=git, run git init + initial commit', false)
  .action(async (cmdOpts) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdExport(ctx, cmdOpts);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

program
  .command('import')
  .description('Import vault from tar.gz or git directory')
  .requiredOption('--input <path>', 'Input archive or directory')
  .option('--format <fmt>', 'tar.gz or git (auto-detect by extension)', '')
  .option('--merge', 'Merge with existing', false)
  .option(
    '--conflict <policy>',
    'On id conflict when merging: skip | overwrite | rename',
    'skip',
  )
  .action(async (cmdOpts) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdImport(ctx, {
        ...cmdOpts,
        format: cmdOpts.format || undefined,
      });
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

program
  .command('mcp-serve')
  .description(
    'Start MCP server (stdio for IDE; --daemon for background HTTP)',
  )
  .option('--stdio', 'Force stdio transport (foreground)', false)
  .option('--http', 'Streamable HTTP transport (foreground)', false)
  .option('--daemon', 'Background HTTP MCP (writes pid under ~/.kmind/run)', false)
  .option('--stop', 'Stop background HTTP MCP daemon', false)
  .option('--status', 'Show background HTTP MCP daemon status', false)
  .option('--host <host>', 'HTTP bind host', '127.0.0.1')
  .option('--port <n>', 'HTTP port (default 7822)', String(7822))
  .action(async (cmdOpts) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      await cmdMcpServe({
        vault: opts.vault,
        json: opts.json,
        stdio: Boolean(cmdOpts.stdio),
        http: Boolean(cmdOpts.http),
        daemon: Boolean(cmdOpts.daemon),
        stop: Boolean(cmdOpts.stop),
        status: Boolean(cmdOpts.status),
        host: cmdOpts.host,
        port: Number(cmdOpts.port),
      });
    } catch (err) {
      fail(err, opts.json ?? false);
    }
  });

program
  .command('ui')
  .description('Open local read-only knowledge UI (127.0.0.1)')
  .option('--port <n>', 'Port (default 7821)', '7821')
  .option('--focus <id>', 'Open with focus asset id')
  .option('--no-open', 'Do not open browser')
  .action(async (cmdOpts) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdUi(ctx, {
        port: Number(cmdOpts.port),
        focus: cmdOpts.focus as string | undefined,
        open: cmdOpts.open as boolean,
      });
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

program
  .command('reindex')
  .description('Rebuild SQLite index from Markdown (re-embeds changed cards)')
  .option('--no-vectors', 'skip the vector step (lexical index only)')
  .action(async (cmdOpts: { vectors?: boolean }) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdReindex(ctx, { noVectors: cmdOpts.vectors === false });
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

const ranker = program.command('ranker').description('Offline ranking weights and query-log synonyms');
ranker
  .command('train')
  .description('Train channel weights; writes ranker.json only if held-out MRR does not drop')
  .requiredOption('--suite <path>', 'Eval suite JSON')
  .action(async (cmdOpts: { suite: string }) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdRankerTrain(ctx, cmdOpts.suite);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });
ranker
  .command('synonyms')
  .description('Mine query-log synonyms into synonyms.json')
  .action(async () => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdRankerSynonyms(ctx);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

const schedule = program
  .command('schedule')
  .description(
    'Auto-maintain vault per platform cron (ingest→compile→lint→reindex). Does not bypass Session dual-gate.',
  );

schedule
  .command('list')
  .description('List cross-vault schedule registry (~/.kmind/schedules.yaml)')
  .action(async () => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdScheduleRegistryList(ctx);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

schedule
  .command('install')
  .description(
    'Register vault jobs in machine-local schedules.yaml (dedupe by vault path)',
  )
  .option('--vault <path|project|personal>', 'Vault root or alias')
  .requiredOption(
    '--jobs <id>',
    'Job id (repeatable): organize | experience_mine | experience_digest | ingest',
    (value: string, prev: string[]) => {
      prev.push(value);
      return prev;
    },
    [] as string[],
  )
  .action(async (cmdOpts: { vault?: string; jobs: string[] }) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdScheduleRegistryInstall(ctx, {
        vault: cmdOpts.vault ?? opts.vault,
        jobs: cmdOpts.jobs as import('@kmind/core').ScheduleJobId[],
      });
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

schedule
  .command('uninstall')
  .description('Remove vault jobs from schedules.yaml (omit --jobs to drop entry)')
  .option('--vault <path|project|personal>', 'Vault root or alias')
  .option(
    '--jobs <id>',
    'Job id to remove (repeatable); default removes entire entry',
    (value: string, prev: string[]) => {
      prev.push(value);
      return prev;
    },
    [] as string[],
  )
  .action(async (cmdOpts: { vault?: string; jobs: string[] }) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdScheduleRegistryUninstall(ctx, {
        vault: cmdOpts.vault ?? opts.vault,
        jobs:
          cmdOpts.jobs.length > 0
            ? (cmdOpts.jobs as import('@kmind/core').ScheduleJobId[])
            : undefined,
      });
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

schedule
  .command('adapters')
  .description(
    'List per-platform cron schedules and last runs for the active vault (legacy name; config key is `platforms`)',
  )
  .action(async () => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdScheduleList(ctx);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

schedule
  .command('set')
  .description('Set cron schedule for a platform (descriptor id)')
  .argument('<platform>', 'Platform id (cursor, claude-code, …; see `kmind plugin list`)')
  .requiredOption('--cron <expr>', '5-field cron, e.g. "0 */6 * * *"')
  .action(async (platform, cmdOpts: { cron: string }) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdScheduleSet(ctx, platform, cmdOpts.cron);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

schedule
  .command('unset')
  .description('Clear cron schedule for a platform')
  .argument('<platform>', 'Platform id')
  .action(async (platform) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdScheduleUnset(ctx, platform);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

schedule
  .command('run')
  .description(
    'Run maintenance now (due platforms, or --force / --platform). Steps: ingest→compile→lint→reindex',
  )
  .option('--platform <id>', 'Only this platform (descriptor id)')
  .addOption(
    new Option('--adapter <name>', 'Deprecated alias for --platform').hideHelp(),
  )
  .option('--force', 'Ignore cron due check', false)
  .action(
    async (cmdOpts: {
      platform?: string;
      adapter?: string;
      force?: boolean;
    }) => {
      const opts = program.opts<{ json?: boolean; vault?: string }>();
      try {
        const ctx = await withVaultOrPrompt(opts);
        await cmdScheduleRun(ctx, {
          platform: cmdOpts.platform ?? cmdOpts.adapter,
          force: Boolean(cmdOpts.force),
        });
        ctx.store.close();
      } catch (err) {
        fail(err, opts.json);
      }
    },
  );

schedule
  .command('start')
  .description(
    'Start schedule daemon (foreground by default; --daemon for background)',
  )
  .option('--daemon', 'Detach to background and print pid', false)
  .action(async (cmdOpts: { daemon?: boolean }) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      const detach = Boolean(cmdOpts.daemon);
      await cmdScheduleStart(ctx, { daemon: detach, vaultOpt: opts.vault });
      // Background parent exits; foreground worker owns the store until signal.
      if (detach) ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

schedule
  .command('stop')
  .description('Stop schedule daemon via PID file')
  .action(async () => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdScheduleStop(ctx);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

schedule
  .command('status')
  .description('Show daemon PID, next due, last runs, and evolution queue preview')
  .action(async () => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdScheduleStatus(ctx);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

const daemon = program
  .command('daemon')
  .description('Cross-vault schedule daemon (reads ~/.kmind/schedules.yaml)');

daemon
  .command('start')
  .description('Run daemon loop for all registry entries (foreground)')
  .option('--detach', 'Background process; print pid', false)
  .action(async (cmdOpts: { detach?: boolean }) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await resolveContext({
        vault: opts.vault,
        json: opts.json,
        allowMissing: true,
      });
      await cmdDaemonStart(ctx, { detach: Boolean(cmdOpts.detach) });
      if (cmdOpts.detach) ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

daemon
  .command('stop')
  .description('Stop cross-vault daemon')
  .action(async () => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await resolveContext({
        vault: opts.vault,
        json: opts.json,
        allowMissing: true,
      });
      await cmdDaemonStop(ctx);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

daemon
  .command('status')
  .description('Registry entries + cross-vault daemon PID')
  .action(async () => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await resolveContext({
        vault: opts.vault,
        json: opts.json,
        allowMissing: true,
      });
      await cmdDaemonStatus(ctx);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

daemon
  .command('install')
  .description('Install OS service (macOS LaunchAgent / Linux systemd user unit)')
  .action(async () => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await resolveContext({
        vault: opts.vault,
        json: opts.json,
        allowMissing: true,
      });
      await cmdDaemonInstall(ctx);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

daemon
  .command('uninstall')
  .description('Remove OS service definition')
  .action(async () => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await resolveContext({
        vault: opts.vault,
        json: opts.json,
        allowMissing: true,
      });
      await cmdDaemonUninstall(ctx);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

const evolution = program
  .command('evolution')
  .description(
    'ADR-002 evolution queue: coverage + lint todos (diagnosis only, never auto-capture)',
  );

evolution
  .command('scan')
  .description('Refresh queue from health + per-project coverage')
  .action(async () => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdEvolutionScan(ctx);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

evolution
  .command('status')
  .description('Show open evolution todos')
  .option('--all', 'Include done/dismissed', false)
  .option('--limit <n>', 'Max items', '50')
  .action(async (cmdOpts: { all?: boolean; limit?: string }) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdEvolutionStatus(ctx, {
        all: Boolean(cmdOpts.all),
        limit: Number(cmdOpts.limit),
      });
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

evolution
  .command('packet')
  .description('Show the read-only rewrite packet for a content todo')
  .argument('<id>', 'Todo id from evolution status')
  .action(async (id: string) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdEvolutionPacket(ctx, id);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

evolution
  .command('ack')
  .description('Mark a todo done|dismissed|open after human/Agent handled it')
  .argument('<id>', 'Todo id from evolution status')
  .option('--status <s>', 'done | dismissed | open', 'done')
  .action(async (id, cmdOpts: { status?: string }) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    const status = (cmdOpts.status ?? 'done') as 'done' | 'dismissed' | 'open';
    if (!['done', 'dismissed', 'open'].includes(status)) {
      fail(
        new Error('--status must be done|dismissed|open'),
        opts.json,
      );
    }
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdEvolutionAck(ctx, id, status);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

const plugin = program
  .command('plugin')
  .description('Install KMind into multi-agent platforms (shared memory layer)');

program
  .command('ingest')
  .description('Ingest platform session transcripts into raw/ + candidate proposals')
  .option('--dry-run', 'Compute report without writing any files', false)
  .option('--policy <off|draft|auto>', 'Override policy for this run (default: config)')
  .option('--sources <json>', 'JSON array of {platform,glob,format} sources (default: config)')
  .action(async (cmdOpts: { dryRun?: boolean; policy?: string; sources?: string }) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      let sources: import('@kmind/shared').IngestSource[] | undefined;
      if (cmdOpts.sources) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(cmdOpts.sources);
        } catch {
          throw new KMindError('--sources must be a JSON array of {platform,glob,format}', {
            category: 'CONFIG_ERROR',
            severity: 'high',
            retryable: false,
            suggestion: 'Example: [{"platform":"openclaw","glob":"~/.openclaw/sessions/**/*.jsonl","format":"plain-jsonl"}]',
          });
        }
        const checked = IngestSourceSchema.array().safeParse(parsed);
        if (!checked.success) {
          throw new KMindError(
            `--sources failed validation: ${checked.error.issues
              .map((i) => `${i.path.join('.')}: ${i.message}`)
              .join('; ')}`,
            {
              category: 'CONFIG_ERROR',
              severity: 'high',
              retryable: false,
              suggestion: 'Each source needs platform, glob and format strings',
            },
          );
        }
        sources = checked.data;
      }
      if (cmdOpts.policy) {
        const policyCheck = IngestPolicyEnum.safeParse(cmdOpts.policy);
        if (!policyCheck.success) {
          throw new KMindError(`--policy must be one of off|draft|auto (got ${cmdOpts.policy})`, {
            category: 'CONFIG_ERROR',
            severity: 'high',
            retryable: false,
            suggestion: 'Use --policy off | draft | auto',
          });
        }
      }
      await cmdIngest(ctx, {
        dryRun: cmdOpts.dryRun,
        policy: cmdOpts.policy,
        sources,
      });
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

const trace = program
  .command('trace')
  .description('Analyze ingested agent traces for kmind effectiveness');

trace
  .command('dsh')
  .description('Summarize deepseek-harness session traces (kmind usage vs explore churn)')
  .option('--limit <n>', 'Max sessions shown, newest first by endedAt', '20')
  .option('--json', 'Machine-readable JSON output', false)
  .action(async (cmdOpts: { limit?: string; json?: boolean }) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    const json = opts.json || cmdOpts.json;
    try {
      const ctx = await withVaultOrPrompt({ ...opts, json });
      await cmdTraceDsh(ctx, { limit: Number(cmdOpts.limit), json });
      ctx.store.close();
    } catch (err) {
      fail(err, json);
    }
  });

plugin
  .command('list')
  .description('List platforms (builtin + ~/.kmind/platforms) with health')
  .action(async () => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await resolveContext({
        vault: opts.vault,
        json: opts.json,
        allowMissing: true,
      });
      await cmdPluginList(ctx);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

plugin
  .command('install')
  .description('Merge MCP config + copy skills for a platform descriptor')
  .argument('<id>', 'Platform id (openclaw | hermes | deepseek-harness | …)')
  .option('--dry-run', 'Report actions without writing files', false)
  .option('--http', 'Register MCP over HTTP :7822 instead of stdio', false)
  .option('--skip-skills', 'Only write MCP config', false)
  .option('--profile <name>', 'Target profile for profile-scoped platforms (dsh)', 'desktop')
  .option(
    '--project-path <dir>',
    'Repo root for project-level MCP config (default: none; use inside target repo)',
  )
  .action(
    async (
      id: string,
      cmdOpts: {
        dryRun?: boolean;
        http?: boolean;
        skipSkills?: boolean;
        profile?: string;
        projectPath?: string;
      },
    ) => {
      const opts = program.opts<{ json?: boolean; vault?: string }>();
      try {
        const ctx = await resolveContext({
          vault: opts.vault,
          json: opts.json,
          allowMissing: true,
        });
        await cmdPluginInstall(ctx, id, {
          dryRun: cmdOpts.dryRun,
          http: cmdOpts.http,
          skipSkills: cmdOpts.skipSkills,
          profile: cmdOpts.profile,
          projectPath: cmdOpts.projectPath,
        });
        ctx.store.close();
      } catch (err) {
        fail(err, opts.json);
      }
    },
  );

plugin
  .command('doctor')
  .description('Validate MCP config, skills, sessions path, optional /health')
  .argument('<id>', 'Platform id')
  .option('--http', 'Also probe http://127.0.0.1:7822/health', false)
  .option('--profile <name>', 'Target profile for profile-scoped platforms (dsh)', 'desktop')
  .option('--project-path <dir>', 'Also check project-level MCP config under this repo root')
  .option('--no-roundtrip', 'Skip the stdio MCP round-trip self check')
  .action(
    async (
      id: string,
      cmdOpts: {
        http?: boolean;
        profile?: string;
        projectPath?: string;
        roundtrip?: boolean;
      },
    ) => {
      const opts = program.opts<{ json?: boolean; vault?: string }>();
      try {
        const ctx = await resolveContext({
          vault: opts.vault,
          json: opts.json,
          allowMissing: true,
        });
        await cmdPluginDoctor(ctx, id, {
          probeHttp: cmdOpts.http,
          profile: cmdOpts.profile,
          projectPath: cmdOpts.projectPath,
          noRoundtrip: cmdOpts.roundtrip === false,
        });
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

plugin
  .command('uninstall')
  .description('Remove only keys/skills recorded in ~/.kmind/plugins.json')
  .argument('<id>', 'Platform id')
  .option('--dry-run', 'Report actions without writing files', false)
  .option('--profile <name>', 'Target profile for profile-scoped platforms (dsh)', 'desktop')
  .action(async (id: string, cmdOpts: { dryRun?: boolean; profile?: string }) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await resolveContext({
        vault: opts.vault,
        json: opts.json,
        allowMissing: true,
      });
      await cmdPluginUninstall(ctx, id, {
        dryRun: cmdOpts.dryRun,
        profile: cmdOpts.profile,
      });
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

const adapters = program
  .command('adapters')
  .description(
    'Deprecated: adapters merged into platform descriptors (use `kmind plugin list` / `kmind setup agent`)',
  );

adapters
  .command('list')
  .description('List platforms in the legacy adapter view (deprecated)')
  .action(async () => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await resolveContext({
        vault: opts.vault,
        json: opts.json,
        allowMissing: true,
      });
      await cmdAdaptersList(ctx);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

adapters
  .command('install')
  .description('Retired — use `kmind setup agent <id>` (descriptor-driven install)')
  .argument('<name>', 'Adapter name')
  .option('--skip-skills', 'Only write MCP config', false)
  .option(
    '--project',
    'Pin MCP --vault to repo .kmind-knowledge/ (Cursor: write .cursor/mcp.json)',
    false,
  )
  .action(async (name, cmdOpts: { skipSkills?: boolean; project?: boolean }) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await resolveContext({
        vault: opts.vault,
        json: opts.json,
        allowMissing: true,
      });
      await cmdAdaptersInstall(ctx, name, {
        skipSkills: cmdOpts.skipSkills,
        project: cmdOpts.project,
      });
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

const skills = program.command('skills').description('Install Agent Skills into AI terminals');

skills
  .command('list')
  .description('List bundled skills and target paths')
  .action(async () => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await resolveContext({
        vault: opts.vault,
        json: opts.json,
        allowMissing: true,
      });
      await cmdSkillsList(ctx);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

skills
  .command('install')
  .description('Copy bundled skills into a terminal (global by default)')
  .argument('[name]', 'Terminal: cursor | claude-code | codex | kiro | qoder')
  .option('--all', 'Install into every supported terminal', false)
  .option('--project', 'Install into cwd project skills dir instead of ~/.…/skills', false)
  .action(async (name: string | undefined, cmdOpts: { all?: boolean; project?: boolean }) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await resolveContext({
        vault: opts.vault,
        json: opts.json,
        allowMissing: true,
      });
      await cmdSkillsInstall(ctx, {
        name,
        all: cmdOpts.all,
        project: cmdOpts.project,
      });
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

const llmCmd = program
  .command('llm')
  .description(
    'LLM provider/model config for agentic knowledge build (API keys stay in env vars)',
  );
llmCmd
  .command('status')
  .description(
    'Show effective provider/model/baseUrl and whether the API key env is present',
  )
  .option('--provider <p>', 'Override provider for this call')
  .option('--model <m>', 'Override model for this call')
  .option('--base-url <url>', 'Override base URL for this call')
  .option('--api-key-env <name>', 'Override key env var name for this call')
  .option('--json-mode <bool>', 'Override response_format json mode for this call')
  .action(
    async (cmdOpts: {
      provider?: string;
      model?: string;
      baseUrl?: string;
      apiKeyEnv?: string;
      jsonMode?: string;
    }) => {
      const opts = program.opts<{ json?: boolean; vault?: string }>();
      try {
        const ctx = await withVaultOrPrompt(opts);
        await cmdLlmStatus(ctx, llmOverridesFromFlags(cmdOpts));
        ctx.store.close();
      } catch (err) {
        fail(err, opts.json);
      }
    },
  );

llmCmd
  .command('set')
  .description(
    'Persist provider/model settings to vault config.yaml (no flags + TTY → interactive wizard)',
  )
  .option('--provider <p>', 'ollama | openai | openai-compatible | anthropic | azure-openai')
  .option('--model <m>', 'Model id, e.g. gpt-4o-mini / claude-sonnet-4-5 / qwen2.5-coder:14b')
  .option(
    '--base-url <url>',
    'Custom OpenAI-format endpoint (required for openai-compatible), e.g. https://gateway/v1',
  )
  .option('--api-key-env <name>', 'Env var name holding the key (default KMIND_LLM_API_KEY)')
  .option('--azure-api-version <v>', 'Azure OpenAI api-version')
  .option('--azure-deployment <name>', 'Azure OpenAI deployment name')
  .option('--json-mode <bool>', 'Send response_format=json_object (true|false, default true)')
  .option('--temperature <n>', 'Sampling temperature 0-2')
  .option(
    '--max-tokens <n>',
    'Max output tokens (0|none|unlimited = 不限制，默认不限制)',
  )
  .option('--timeout-ms <n>', 'Request timeout in ms')
  .option('--max-input-chars <n>', 'Evidence budget per dig task')
  .action(
    async (cmdOpts: {
      provider?: string;
      model?: string;
      baseUrl?: string;
      apiKeyEnv?: string;
      azureApiVersion?: string;
      azureDeployment?: string;
      jsonMode?: string;
      temperature?: string;
      maxTokens?: string;
      timeoutMs?: string;
      maxInputChars?: string;
    }) => {
      const opts = program.opts<{ json?: boolean; vault?: string }>();
      try {
        const ctx = await withVaultOrPrompt(opts);
        await cmdLlmSet(ctx, cmdOpts);
        ctx.store.close();
      } catch (err) {
        fail(err, opts.json);
      }
    },
  );

llmCmd
  .command('provider')
  .description(
    'Interactive provider setup: pick provider, base URL and key env (like `ocr config provider`)',
  )
  .action(async () => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdLlmProviderInteractive(ctx);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

llmCmd
  .command('model')
  .description(
    'Interactive model picker: lists models from the endpoint then saves the choice',
  )
  .action(async () => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdLlmModelInteractive(ctx);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

llmCmd
  .command('test')
  .description('One minimal chat round-trip to verify provider/model/key')
  .option('--prompt <text>', 'Custom probe prompt')
  .option('--provider <p>', 'Override provider for this call')
  .option('--model <m>', 'Override model for this call')
  .option('--base-url <url>', 'Override base URL for this call')
  .option('--api-key-env <name>', 'Override key env var name for this call')
  .option('--json-mode <bool>', 'Override response_format json mode for this call')
  .action(
    async (cmdOpts: {
      prompt?: string;
      provider?: string;
      model?: string;
      baseUrl?: string;
      apiKeyEnv?: string;
      jsonMode?: string;
    }) => {
      const opts = program.opts<{ json?: boolean; vault?: string }>();
      try {
        const ctx = await withVaultOrPrompt(opts);
        await cmdLlmTest(ctx, {
          prompt: cmdOpts.prompt,
          overrides: llmOverridesFromFlags(cmdOpts),
        });
        ctx.store.close();
      } catch (err) {
        fail(err, opts.json);
      }
    },
  );

program
  .command('hook')
  .description('Lifecycle hook entrypoint')
  .argument('<event>', 'Hook event name')
  .option('--query <text>', 'Scenario query for hook prompt-context')
  .action(async (event, cmdOpts: { query?: string }) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdHook(ctx, event, cmdOpts.query);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

function toNumeric(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : Number.NaN;
}

async function withVaultOrPrompt(opts: {
  json?: boolean;
  vault?: string;
}): Promise<Awaited<ReturnType<typeof resolveContext>>> {
  try {
    return await resolveContext({ vault: opts.vault, json: opts.json });
  } catch (err) {
    if (
      !opts.json &&
      err &&
      typeof err === 'object' &&
      'category' in err &&
      (err as { category: string }).category === 'CONFIG_ERROR' &&
      process.stdin.isTTY
    ) {
      const rl = readline.createInterface({ input, output });
      const answer = await rl.question('Vault missing. Generate config now with kmind init? [Y/n] ');
      rl.close();
      if (answer.trim() === '' || /^y/i.test(answer)) {
        return resolveContext({
          vault: opts.vault,
          json: opts.json,
          allowMissing: true,
        });
      }
    }
    throw err;
  }
}

const experience = program
  .command('experience')
  .description(
    'Personal experience library (global vault: language → industry → cards)',
  );

experience
  .command('init')
  .description(
    'Initialize personal experience vault + taxonomy.yaml（TTY 下引导可跳过配置）',
  )
  .option('--force-wizard', '强制再跑首次配置向导', false)
  .option('--skip-wizard', '跳过首次配置向导', false)
  .action(async (cmdOpts: { forceWizard?: boolean; skipWizard?: boolean }) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await resolveExperienceContext(opts);
      await cmdExperienceInit(ctx, {
        force: cmdOpts.forceWizard === true,
        skip: cmdOpts.skipWizard === true,
      });
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

experience
  .command('where')
  .description('Show resolved personal vault path')
  .action(async () => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await resolveExperienceContext(opts);
      await cmdExperienceWhere(ctx);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

experience
  .command('capture <content>')
  .description('Capture into personal tree (requires --language)')
  .requiredOption('--language <id>', 'Language taxonomy id (e.g. typescript)')
  .option('--industry <id>', 'Industry id (default: general)', 'general')
  .option('--type <type>', 'Asset type', 'pitfall')
  .option('--title <title>', 'Title')
  .action(
    async (
      content: string,
      cmdOpts: {
        language: string;
        industry?: string;
        type?: string;
        title?: string;
      },
    ) => {
      const opts = program.opts<{ json?: boolean; vault?: string }>();
      try {
        const ctx = await resolveExperienceContext(opts);
        await cmdExperienceCapture(ctx, content, cmdOpts);
        ctx.store.close();
      } catch (err) {
        fail(err, opts.json);
      }
    },
  );

{
  const candidate = experience
    .command('candidate')
    .description('Experience candidates (audit queue; not knowledge)');
  candidate
    .command('create <content>')
    .requiredOption('--language <id>', 'Language id')
    .option('--industry <id>', 'Industry id', 'general')
    .option('--type <type>', 'Asset type', 'pitfall')
    .option('--title <title>', 'Title')
    .action(
      async (
        content: string,
        cmdOpts: {
          language: string;
          industry?: string;
          type?: string;
          title?: string;
        },
      ) => {
        const opts = program.opts<{ json?: boolean; vault?: string }>();
        try {
          const ctx = await resolveExperienceContext(opts);
          await cmdExperienceCandidateCreate(ctx, content, cmdOpts);
          ctx.store.close();
        } catch (err) {
          fail(err, opts.json);
        }
      },
    );
  candidate
    .command('list')
    .option('--status <status>', 'open|approved|rejected|merged')
    .action(async (cmdOpts: { status?: string }) => {
      const opts = program.opts<{ json?: boolean; vault?: string }>();
      try {
        const ctx = await resolveExperienceContext(opts);
        await cmdExperienceCandidateList(ctx, cmdOpts);
        ctx.store.close();
      } catch (err) {
        fail(err, opts.json);
      }
    });
}

experience
  .command('review')
  .description('Approve / reject / merge / delete candidates or assets')
  .argument(
    '<action>',
    'approve|reject|merge|delete-candidate|delete-asset',
  )
  .requiredOption('--id <id>', 'Candidate or asset id')
  .option('--prefer-existing <assetId>', 'For merge')
  .option('--notes <text>', 'Reject notes')
  .action(
    async (
      action: string,
      cmdOpts: { id: string; preferExisting?: string; notes?: string },
    ) => {
      const opts = program.opts<{ json?: boolean; vault?: string }>();
      try {
        const ctx = await resolveExperienceContext(opts);
        const allowed = [
          'approve',
          'reject',
          'merge',
          'delete-candidate',
          'delete-asset',
        ] as const;
        if (!allowed.includes(action as (typeof allowed)[number])) {
          throw new Error(`Unknown review action: ${action}`);
        }
        await cmdExperienceReview(
          ctx,
          action as (typeof allowed)[number],
          {
            id: cmdOpts.id,
            preferExistingId: cmdOpts.preferExisting,
            notes: cmdOpts.notes,
          },
        );
        ctx.store.close();
      } catch (err) {
        fail(err, opts.json);
      }
    },
  );

experience
  .command('digest')
  .description('Generate daily experience digest (review entrypoint)')
  .option('--date <YYYY-MM-DD>', 'Digest date (UTC)')
  .option('--show', 'Print Markdown to stdout', false)
  .action(async (cmdOpts: { date?: string; show?: boolean }) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await resolveExperienceContext(opts);
      await cmdExperienceDigest(ctx, cmdOpts);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

{
  const taxonomy = experience
    .command('taxonomy')
    .description('Language / industry vocabulary');
  taxonomy
    .command('list')
    .description('List taxonomy')
    .action(async () => {
      const opts = program.opts<{ json?: boolean; vault?: string }>();
      try {
        const ctx = await resolveExperienceContext(opts);
        await cmdExperienceTaxonomy(ctx, 'list');
        ctx.store.close();
      } catch (err) {
        fail(err, opts.json);
      }
    });
  taxonomy
    .command('add-language')
    .requiredOption('--language <id>', 'Language id')
    .option('--label <label>', 'Display label')
    .action(async (cmdOpts: { language: string; label?: string }) => {
      const opts = program.opts<{ json?: boolean; vault?: string }>();
      try {
        const ctx = await resolveExperienceContext(opts);
        await cmdExperienceTaxonomy(ctx, 'add-language', cmdOpts);
        ctx.store.close();
      } catch (err) {
        fail(err, opts.json);
      }
    });
  taxonomy
    .command('add-industry')
    .requiredOption('--language <id>', 'Language id')
    .requiredOption('--industry <id>', 'Industry id')
    .option('--label <label>', 'Display label')
    .action(
      async (cmdOpts: {
        language: string;
        industry: string;
        label?: string;
      }) => {
        const opts = program.opts<{ json?: boolean; vault?: string }>();
        try {
          const ctx = await resolveExperienceContext(opts);
          await cmdExperienceTaxonomy(ctx, 'add-industry', cmdOpts);
          ctx.store.close();
        } catch (err) {
          fail(err, opts.json);
        }
      },
    );
}

{
  const sync = experience
    .command('sync')
    .description('Git remote slave sync for personal experience vault');
  sync
    .command('init')
    .requiredOption('--remote <url>', 'Git remote URL')
    .option('--branch <name>', 'Branch', 'main')
    .option('--force-wizard', '强制再跑首次配置向导', false)
    .option('--skip-wizard', '跳过首次配置向导', false)
    .action(
      async (cmdOpts: {
        remote: string;
        branch?: string;
        forceWizard?: boolean;
        skipWizard?: boolean;
      }) => {
        const opts = program.opts<{ json?: boolean; vault?: string }>();
        try {
          const ctx = await resolveExperienceContext(opts);
          await cmdExperienceSync(ctx, 'init', {
            remote: cmdOpts.remote,
            branch: cmdOpts.branch,
            onboard: {
              force: cmdOpts.forceWizard === true,
              skip: cmdOpts.skipWizard === true,
            },
          });
          ctx.store.close();
        } catch (err) {
          fail(err, opts.json);
        }
      },
    );
  for (const action of ['push', 'pull', 'status', 'retry'] as const) {
    sync
      .command(action)
      .description(`Git sync ${action}`)
      .action(async () => {
        const opts = program.opts<{ json?: boolean; vault?: string }>();
        try {
          const ctx = await resolveExperienceContext(opts);
          await cmdExperienceSync(ctx, action);
          ctx.store.close();
        } catch (err) {
          fail(err, opts.json);
        }
      });
  }
  sync
    .command('history')
    .option('--limit <n>', 'Log lines', '20')
    .action(async (cmdOpts: { limit?: string }) => {
      const opts = program.opts<{ json?: boolean; vault?: string }>();
      try {
        const ctx = await resolveExperienceContext(opts);
        await cmdExperienceSync(ctx, 'history', {
          limit: Number(cmdOpts.limit ?? 20),
        });
        ctx.store.close();
      } catch (err) {
        fail(err, opts.json);
      }
    });
}

experience
  .command('migrate-layout')
  .description('Move flat personal cards into language/industry directories')
  .action(async () => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await resolveExperienceContext(opts);
      await cmdExperienceMigrateLayout(ctx);
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

{
  const mine = experience
    .command('mine')
    .description(
      'Mine personal experience from registered local git repos (commits + uncommitted)',
    );
  mine
    .command('register')
    .requiredOption('--repo <path>', 'Local project git root')
    .action(async (cmdOpts: { repo: string }) => {
      const opts = program.opts<{ json?: boolean; vault?: string }>();
      try {
        const ctx = await resolveExperienceContext(opts);
        await cmdExperienceMine(ctx, 'register', cmdOpts);
        ctx.store.close();
      } catch (err) {
        fail(err, opts.json);
      }
    });
  mine
    .command('unregister')
    .requiredOption('--repo <path>', 'Local project git root')
    .action(async (cmdOpts: { repo: string }) => {
      const opts = program.opts<{ json?: boolean; vault?: string }>();
      try {
        const ctx = await resolveExperienceContext(opts);
        await cmdExperienceMine(ctx, 'unregister', cmdOpts);
        ctx.store.close();
      } catch (err) {
        fail(err, opts.json);
      }
    });
  mine
    .command('list')
    .description('List registered mine repos')
    .action(async () => {
      const opts = program.opts<{ json?: boolean; vault?: string }>();
      try {
        const ctx = await resolveExperienceContext(opts);
        await cmdExperienceMine(ctx, 'list');
        ctx.store.close();
      } catch (err) {
        fail(err, opts.json);
      }
    });
  mine
    .command('discover')
    .description(
      'Find git repos with .kmind-knowledge under --root (use --register to save)',
    )
    .option('--root <path>', 'Scan root directory')
    .option('--depth <n>', 'Max directory depth', '4')
    .option('--register', 'Register discovered repos in mine.repos', false)
    .action(
      async (cmdOpts: { root?: string; depth?: string; register?: boolean }) => {
        const opts = program.opts<{ json?: boolean; vault?: string }>();
        try {
          const ctx = await resolveExperienceContext(opts);
          await cmdExperienceMineDiscover(ctx, {
            root: cmdOpts.root,
            depth: cmdOpts.depth ? Number(cmdOpts.depth) : undefined,
            register: Boolean(cmdOpts.register),
          });
          ctx.store.close();
        } catch (err) {
          fail(err, opts.json);
        }
      },
    );
  mine
    .command('run')
    .description('Scan registered repos → draft experience cards (LLM preferred)')
    .option('--dry-run', 'Do not write cards', false)
    .option('--no-working-tree', 'Skip uncommitted changes', false)
    .action(async (cmdOpts: { dryRun?: boolean; workingTree?: boolean }) => {
      const opts = program.opts<{ json?: boolean; vault?: string }>();
      try {
        const ctx = await resolveExperienceContext(opts);
        await cmdExperienceMine(ctx, 'run', {
          dryRun: cmdOpts.dryRun,
          // commander --no-working-tree sets workingTree=false
          noWorkingTree: cmdOpts.workingTree === false,
        });
        ctx.store.close();
      } catch (err) {
        fail(err, opts.json);
      }
    });
}

experience
  .command('confirm-drafts')
  .description(
    'Publish draft experience cards (mine output) then optionally push git',
  )
  .option('--date <YYYY-MM-DD>', 'Only drafts from this UTC date')
  .option('--push', 'Force push after confirm', false)
  .option('--no-push', 'Do not push even if config says so', false)
  .action(
    async (cmdOpts: { date?: string; push?: boolean; noPush?: boolean }) => {
      const opts = program.opts<{ json?: boolean; vault?: string }>();
      try {
        const ctx = await resolveExperienceContext(opts);
        await cmdExperienceConfirmDrafts(ctx, {
          date: cmdOpts.date,
          push: cmdOpts.push,
          noPush: cmdOpts.noPush,
        });
        ctx.store.close();
      } catch (err) {
        fail(err, opts.json);
      }
    },
  );

function parseOrganizeInitMode(
  raw: string | undefined,
): 'off' | 'proposals' | 'auto' | undefined {
  const mode = raw?.trim();
  if (!mode) return undefined;
  if (mode === 'off' || mode === 'proposals' || mode === 'auto') return mode;
  throw new KMindError(`invalid --organize mode: ${mode}`, {
    category: 'CONFIG_ERROR',
    severity: 'medium',
    retryable: true,
    suggestion: 'Use --organize off|proposals|auto',
  });
}

const evalCmd = program
  .command('eval')
  .description('Task-level evaluation suite (time-split views + ablations)');

evalCmd
  .command('content')
  .description('Score FEATURE_TREE questions, contract pass rate, and case closure')
  .requiredOption('--project <name>', 'Project scope')
  .action(async (cmdOpts: { project: string }) => {
    const opts = program.opts<{ json?: boolean; vault?: string }>();
    try {
      const ctx = await withVaultOrPrompt(opts);
      await cmdEvalContent(ctx, { project: cmdOpts.project });
      ctx.store.close();
    } catch (err) {
      fail(err, opts.json);
    }
  });

evalCmd
  .command('run')
  .description('Run eval suite JSON (deterministic; no LLM/network)')
  .requiredOption('--suite <file>', 'Eval suite JSON file')
  .option(
    '--ablations <list>',
    'Comma-separated: full,no_anchors,no_semantics,no_lessons',
  )
  .option('--views <list>', 'Comma-separated: frozen,current')
  .action(
    async (cmdOpts: {
      suite: string;
      ablations?: string;
      views?: string;
    }) => {
      const opts = program.opts<{ json?: boolean; vault?: string }>();
      try {
        const ctx = await withVaultOrPrompt(opts);
        await cmdEvalRun(ctx, {
          suite: cmdOpts.suite,
          ablations: cmdOpts.ablations,
          views: cmdOpts.views,
        });
        ctx.store.close();
      } catch (err) {
        fail(err, opts.json);
      }
    },
  );

program.parseAsync(process.argv).catch((err) => fail(err, false));
