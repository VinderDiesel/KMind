import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  EVOLUTION_QUEUE_VERSION,
  EvolutionQueueSchema,
  type EvolutionQueue,
  type EvolutionTodo,
  type RecallCause,
  type RecallFeedbackEntry,
} from '@kmind/shared';
import type { Vault } from '../storage/vault.js';
import type { SqliteStore } from '../storage/sqlite-store.js';
import { runHealthCheck } from '../health/checker.js';
import { inferCodeRootFromVault } from '../query/anchor-fs.js';
import { assessProjectCoverage } from '../query/coverage.js';
import {
  buildRewritePacket,
  inventoryProjectContent,
  loadFeatureTreeInventory,
} from '../query/content-inventory.js';
import { buildBootstrapPlanForVault } from '../bootstrap/vault-plan.js';
import { loadRecentRecallFeedback } from '../observability/recall-feedback.js';

/** Window used to triage recall feedback causes into evolution todos. */
export const FEEDBACK_TRIAGE_WINDOW_HOURS = 168;

/**
 * Path for persisted evolution todo queue under vault audit/.
 */
export function evolutionQueuePath(vault: Vault): string {
  return path.join(vault.auditDir, 'evolution-queue.json');
}

/**
 * Load evolution queue (empty default if missing).
 */
export async function loadEvolutionQueue(vault: Vault): Promise<EvolutionQueue> {
  const file = evolutionQueuePath(vault);
  try {
    const raw = await fs.readFile(file, 'utf8');
    const parsed = EvolutionQueueSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data;
  } catch {
    /* missing */
  }
  return emptyQueue(new Date().toISOString());
}

/**
 * Persist evolution queue.
 */
export async function saveEvolutionQueue(
  vault: Vault,
  queue: EvolutionQueue,
): Promise<void> {
  await fs.mkdir(vault.auditDir, { recursive: true });
  const file = evolutionQueuePath(vault);
  const tmp = `${file}.${process.pid}.tmp`;
  const payload = `${JSON.stringify(EvolutionQueueSchema.parse(queue), null, 2)}\n`;
  await fs.writeFile(tmp, payload, 'utf8');
  await fs.rename(tmp, file);
}

export interface EvolutionScanResult {
  queue: EvolutionQueue;
  path: string;
}

/**
 * Scan lint + per-project coverage into an evolution todo queue (ADR-002).
 * Diagnosis only — does not capture or rewrite assets.
 * Coverage codes (including `type_mono`) become open todos for agents to fix manually.
 */
export async function runEvolutionScan(
  vault: Vault,
  store: SqliteStore,
): Promise<EvolutionScanResult> {
  const scannedAt = new Date().toISOString();
  const prev = await loadEvolutionQueue(vault);
  const preserved = new Map(
    prev.items
      .filter((i) => i.status === 'done' || i.status === 'dismissed')
      .map((i) => [i.id, i]),
  );

  const byId = new Map<string, EvolutionTodo>();
  const upsert = (todo: EvolutionTodo) => {
    const prevTodo = byId.get(todo.id);
    if (!prevTodo) {
      byId.set(todo.id, todo);
      return;
    }
    // Prefer higher severity; keep preserved non-open status.
    const rank = { high: 0, medium: 1, low: 2 };
    if (rank[todo.severity] < rank[prevTodo.severity]) {
      byId.set(todo.id, { ...todo, status: prevTodo.status });
    }
  };

  const health = await runHealthCheck(vault, store);
  for (const issue of health.issues) {
    if (issue.rule === 'duplicate_detail' || issue.rule === 'case_chain') {
      continue;
    }
    const id = todoId(
      'health',
      issue.rule,
      `${issue.assetId ?? ''}:${issue.message}`,
    );
    const kept = preserved.get(id);
    upsert({
      id,
      source: 'health',
      severity: issue.severity,
      assetId: issue.assetId,
      code: issue.rule,
      message: issue.message,
      nextAction: `Fix health:${issue.rule}${issue.assetId ? ` on ${issue.assetId}` : ''} — ${issue.message}`,
      status: kept?.status ?? 'open',
      updatedAt: scannedAt,
    });
  }

  const assets = await store.queryAssets({ limit: 100_000 });
  const projects = [
    ...new Set(
      assets
        .map((a) => a.project)
        .filter((p) => p && p !== 'global'),
    ),
  ].sort();

  const codeRoot = inferCodeRootFromVault(vault.root);
  for (const project of projects) {
    const report = assessProjectCoverage(assets, { project, codeRoot });
    for (const issue of report.issues) {
      const isAnchor = issue.code.startsWith('broken_anchor');
      const id = todoId(
        isAnchor ? 'anchor' : 'coverage',
        issue.code,
        `${project}:${issue.assetId ?? ''}:${issue.message}`,
      );
      const kept = preserved.get(id);
      upsert({
        id,
        source: isAnchor ? 'anchor' : 'coverage',
        severity: issue.severity,
        project,
        assetId: issue.assetId,
        code: issue.code,
        message: issue.message,
        nextAction: isAnchor
          ? `更新 ${issue.assetId ?? '<asset>'} 的「## 代码锚点」（路径/符号已失效），或确认过期后 kmind_retire_expired；kmind_coverage 复验`
          : report.nextActions[0],
        status: kept?.status ?? 'open',
        updatedAt: scannedAt,
      });
    }
    for (const action of report.nextActions.slice(0, 5)) {
      const id = todoId('coverage', 'next_action', `${project}:${action}`);
      const kept = preserved.get(id);
      upsert({
        id,
        source: 'coverage',
        severity: report.complete ? 'low' : 'medium',
        project,
        code: 'next_action',
        message: action,
        nextAction: action,
        status: kept?.status ?? 'open',
        updatedAt: scannedAt,
      });
    }

    const featureTree = await loadFeatureTreeInventory(vault.root);
    const inventory = inventoryProjectContent(assets, {
      project,
      featureTree,
    });
    for (const gap of inventory.gaps) {
      if (gap.severity === 'low') continue;
      const packet = buildRewritePacket(gap);
      const id = todoId(
        'content',
        gap.kind,
        `${project}:${gap.assetId ?? ''}:${gap.message}`,
      );
      const kept = preserved.get(id);
      upsert({
        id,
        source: 'content',
        severity: gap.severity,
        project,
        ...(gap.assetId ? { assetId: gap.assetId } : {}),
        code: gap.kind,
        message: gap.message,
        nextAction: packet.nextAction,
        rewritePacket: packet,
        status: kept?.status ?? 'open',
        updatedAt: scannedAt,
      });
    }

    // ADR-004: open DigTasks become bootstrap evolution todos (diagnosis only).
    try {
      const plan = await buildBootstrapPlanForVault(vault, store, {
        project,
        repoRoot: codeRoot,
      });
      for (const group of plan.groups) {
        for (const task of group.tasks) {
          if (task.status === 'done') continue;
          const id = todoId('bootstrap', 'dig_task', `${project}:${task.id}`);
          const kept = preserved.get(id);
          upsert({
            id,
            source: 'bootstrap',
            severity: 'medium',
            project,
            code: 'dig_task',
            message: `${group.label}: ${task.titleHint} (${task.candidateType})`,
            digTaskId: task.id,
            groupLabel: group.label,
            nextAction: `Delegate group="${group.label}" then dig ${task.id}; capture with bootstrapTask=${task.id}; kmind_coverage`,
            status: kept?.status ?? 'open',
            updatedAt: scannedAt,
          });
        }
      }
    } catch {
      // Inventory failure must not abort coverage/health evolution scan.
    }
  }

  // Feedback attribution triage (diagnosis only): group recent caused feedback
  // by (project, cause) into one feedback todo per group.
  try {
    const feedback = await loadRecentRecallFeedback(vault.auditDir, {
      windowHours: FEEDBACK_TRIAGE_WINDOW_HOURS,
    });
    const groups = new Map<
      string,
      { project?: string; cause: RecallCause; entries: RecallFeedbackEntry[] }
    >();
    for (const entry of feedback) {
      if (!entry.cause) continue;
      const project = entry.project?.trim() || undefined;
      const key = `${project ?? '_global'}|${entry.cause}`;
      const group = groups.get(key);
      if (group) {
        group.entries.push(entry);
      } else {
        groups.set(key, {
          project,
          cause: entry.cause,
          entries: [entry],
        });
      }
    }
    const severityByCause: Record<RecallCause, EvolutionTodo['severity']> = {
      missing_content: 'high',
      wrong_mapping: 'high',
      retrieval: 'medium',
      not_applied: 'medium',
      schema: 'low',
    };
    for (const group of groups.values()) {
      const { project, cause, entries } = group;
      const id = todoId('feedback', cause, project ?? '');
      const kept = preserved.get(id);
      const latestAt = entries.reduce(
        (max, e) => (e.timestamp > max ? e.timestamp : max),
        entries[0]!.timestamp,
      );
      const sampleIds = [
        ...new Set(
          entries
            .map((e) => e.focusId?.trim())
            .filter((v): v is string => Boolean(v)),
        ),
      ].slice(0, 3);
      const firstFocus = sampleIds[0] ?? '<focusId>';
      const firstQuery =
        entries.map((e) => e.query?.trim()).find(Boolean) ?? '<query>';
      const projectLabel = project ?? '<project>';
      const nextAction = feedbackNextAction({
        cause,
        query: firstQuery,
        project: projectLabel,
        focusId: firstFocus,
      });
      upsert({
        id,
        source: 'feedback',
        severity: severityByCause[cause],
        ...(project ? { project } : {}),
        code: cause,
        cause,
        message: `Recall 归因 ${cause} ×${entries.length}（最近 ${latestAt}）— 样本：${
          sampleIds.length > 0 ? sampleIds.join('、') : '(无 focusId)'
        }`,
        nextAction,
        status: kept?.status ?? 'open',
        updatedAt: scannedAt,
      });
    }
  } catch {
    // Feedback read failures must not abort health/coverage evolution scan.
  }

  try {
    const feedback = await loadRecentRecallFeedback(vault.auditDir, {
      windowHours: FEEDBACK_TRIAGE_WINDOW_HOURS,
    });
    const unapplied = new Map<string, number>();
    for (const entry of feedback) {
      const focus = entry.focusId?.trim();
      if (!focus || entry.applied === true) continue;
      unapplied.set(focus, (unapplied.get(focus) ?? 0) + 1);
    }
    for (const [assetId, count] of unapplied) {
      if (count < 2) continue;
      const packet = buildRewritePacket({
        kind: 'unapplied_gap',
        severity: 'medium',
        assetId,
        message: `召回 ${count} 次仍未 applied`,
        missing: ['适用场景', '适用边界', '验证方式'],
      });
      const id = todoId('content', 'unapplied_gap', assetId);
      const kept = preserved.get(id);
      upsert({
        id,
        source: 'content',
        severity: 'medium',
        assetId,
        code: 'unapplied_gap',
        message: `卡片 ${assetId} 被召回 ${count} 次但未标记 applied`,
        nextAction: packet.nextAction,
        rewritePacket: packet,
        status: kept?.status ?? 'open',
        updatedAt: scannedAt,
      });
    }
  } catch {
    // Unapplied feedback is diagnostic; scan continues.
  }

  // Keep preserved done/dismissed that disappeared from scan (history).
  for (const [id, item] of preserved) {
    if (!byId.has(id)) {
      byId.set(id, item);
    }
  }

  const items = [...byId.values()];

  const open = items.filter((i) => i.status === 'open');
  const queue = EvolutionQueueSchema.parse({
    version: EVOLUTION_QUEUE_VERSION,
    scannedAt,
    items: rankItems(items),
    summary: {
      open: open.length,
      high: open.filter((i) => i.severity === 'high').length,
      medium: open.filter((i) => i.severity === 'medium').length,
      low: open.filter((i) => i.severity === 'low').length,
      projects: projects.length,
    },
  });

  await saveEvolutionQueue(vault, queue);
  return { queue, path: evolutionQueuePath(vault) };
}

/**
 * Mark a todo done/dismissed/open without re-scanning.
 */
export async function updateEvolutionTodoStatus(
  vault: Vault,
  todoIdValue: string,
  status: EvolutionTodo['status'],
): Promise<EvolutionQueue> {
  const queue = await loadEvolutionQueue(vault);
  const now = new Date().toISOString();
  const items = queue.items.map((i) =>
    i.id === todoIdValue ? { ...i, status, updatedAt: now } : i,
  );
  const open = items.filter((i) => i.status === 'open');
  const next = EvolutionQueueSchema.parse({
    ...queue,
    items,
    summary: {
      ...queue.summary,
      open: open.length,
      high: open.filter((i) => i.severity === 'high').length,
      medium: open.filter((i) => i.severity === 'medium').length,
      low: open.filter((i) => i.severity === 'low').length,
    },
  });
  await saveEvolutionQueue(vault, next);
  return next;
}

function emptyQueue(scannedAt: string): EvolutionQueue {
  return EvolutionQueueSchema.parse({
    version: EVOLUTION_QUEUE_VERSION,
    scannedAt,
    items: [],
    summary: { open: 0, high: 0, medium: 0, low: 0, projects: 0 },
  });
}

function feedbackNextAction(input: {
  cause: RecallCause;
  query: string;
  project: string;
  focusId: string;
}): string {
  switch (input.cause) {
    case 'missing_content':
      return `kmind pack "${input.query}" → 补齐后 kmind capture --project ${input.project}；处理完 kmind evolution ack <id>`;
    case 'wrong_mapping':
      return `kmind pack --id ${input.focusId} --detail full 核对；建新卡 supersedes 旧卡（禁止改写旧卡）；ack`;
    case 'retrieval':
      return `核对标题/关键词/适用场景/related 挂图；调整后重跑 kmind pack 验证；ack`;
    case 'not_applied':
      return `kmind pack --id ${input.focusId} --detail full；补强实现方式/红线规避/验证方式；ack`;
    case 'schema':
      return `检查契约/Zod schema 并补测试；ack`;
  }
}

function todoId(source: string, code: string, key: string): string {
  const h = createHash('sha1')
    .update(`${source}|${code}|${key}`)
    .digest('hex')
    .slice(0, 12);
  return `${source}:${code}:${h}`;
}

function rankItems(items: EvolutionTodo[]): EvolutionTodo[] {
  const rank = { high: 0, medium: 1, low: 2 };
  return [...items].sort((a, b) => {
    if (a.status !== b.status) {
      return a.status === 'open' ? -1 : b.status === 'open' ? 1 : 0;
    }
    return rank[a.severity] - rank[b.severity];
  });
}
