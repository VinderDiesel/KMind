import type { KnowledgeType } from '@kmind/shared';
import type { SqliteStore } from '../storage/sqlite-store.js';
import type { HealthIssue } from '../health/rules/expiry.js';
import type { EgoLink, EgoNode } from './ego.js';
import {
  buildGlobalGraph,
  GLOBAL_DEFAULT_NODE_CAP,
  GLOBAL_MAX_NODE_CAP,
  type GlobalGraph,
} from './global-graph.js';

export type FusedVaultLabel = 'project' | 'personal';

export interface FusedGlobalNode extends EgoNode {
  vault: FusedVaultLabel;
  /** True when a personal asset with the same id/title+type was folded in. */
  alsoInPersonal?: boolean;
}

export interface FusedEgoLink extends EgoLink {
  vault: FusedVaultLabel;
}

export interface FusedGlobalGraph {
  mode: 'fusion';
  nodeCap: number;
  truncated: boolean;
  totalCandidates: number;
  vaults: { project: boolean; personal: boolean };
  nodes: FusedGlobalNode[];
  links: FusedEgoLink[];
}

export interface FusedGraphSource {
  store: SqliteStore;
  healthIssues?: HealthIssue[];
}

export interface BuildFusedGlobalGraphOptions {
  project?: string;
  types?: KnowledgeType[];
  nodeCap?: number;
}

/**
 * Fuse project and personal vault graphs without inventing cross-vault edges.
 * - Nodes are folded across vaults by `id` or `title+type` (project side wins,
 *   personal match sets `alsoInPersonal`).
 * - Links stay inside their origin vault and are deduped by
 *   `(vault, source, target, relationType)`.
 * - Node budget is split project:personal = 7:3; a missing vault degrades to
 *   a single-vault graph using the full budget.
 */
export async function buildFusedGlobalGraph(
  sources: {
    project?: FusedGraphSource | null;
    personal?: FusedGraphSource | null;
  },
  options?: BuildFusedGlobalGraphOptions,
): Promise<FusedGlobalGraph> {
  const nodeCap = Math.min(
    Math.max(1, options?.nodeCap ?? GLOBAL_DEFAULT_NODE_CAP),
    GLOBAL_MAX_NODE_CAP,
  );
  const projectSource = sources.project ?? null;
  const personalSource = sources.personal ?? null;
  const hasProject = Boolean(projectSource);
  const hasPersonal = Boolean(personalSource);

  let projectCap = nodeCap;
  let personalCap = nodeCap;
  if (hasProject && hasPersonal) {
    projectCap = Math.max(1, Math.floor((nodeCap * 7) / 10));
    personalCap = Math.max(0, nodeCap - projectCap);
  }

  const projectGraph: GlobalGraph | null = projectSource
    ? await buildGlobalGraph(projectSource.store, {
        project: options?.project,
        types: options?.types,
        nodeCap: projectCap,
        healthIssues: projectSource.healthIssues,
      })
    : null;
  const personalGraph: GlobalGraph | null =
    personalSource && personalCap > 0
      ? await buildGlobalGraph(personalSource.store, {
          types: options?.types,
          nodeCap: personalCap,
          healthIssues: personalSource.healthIssues,
        })
      : null;

  const nodes: FusedGlobalNode[] = [];
  const nodeById = new Map<string, FusedGlobalNode>();
  const nodeByTitleType = new Map<string, FusedGlobalNode>();

  for (const n of projectGraph?.nodes ?? []) {
    const fused: FusedGlobalNode = { ...n, vault: 'project' };
    nodes.push(fused);
    nodeById.set(fused.id, fused);
    nodeByTitleType.set(titleTypeKey(fused.title, fused.type), fused);
  }

  // personal asset id -> canonical fused node id
  const personalIdMap = new Map<string, string>();
  for (const n of personalGraph?.nodes ?? []) {
    const byId = nodeById.get(n.id);
    const byTitle = nodeByTitleType.get(titleTypeKey(n.title, n.type));
    const match = byId ?? byTitle;
    if (match) {
      if (match.vault === 'project') match.alsoInPersonal = true;
      personalIdMap.set(n.id, match.id);
      continue;
    }
    const fused: FusedGlobalNode = { ...n, vault: 'personal' };
    nodes.push(fused);
    nodeById.set(fused.id, fused);
    nodeByTitleType.set(titleTypeKey(fused.title, fused.type), fused);
    personalIdMap.set(n.id, fused.id);
  }

  const keptIds = new Set(nodes.map((n) => n.id));
  const links: FusedEgoLink[] = [];
  const seenLinks = new Set<string>();
  const pushLink = (
    vault: FusedVaultLabel,
    source: string,
    target: string,
    relationType: string,
  ) => {
    if (!keptIds.has(source) || !keptIds.has(target)) return;
    if (source === target) return;
    const key = `${vault}|${source}|${target}|${relationType}`;
    if (seenLinks.has(key)) return;
    seenLinks.add(key);
    links.push({ vault, source, target, relationType });
  };

  for (const l of projectGraph?.links ?? []) {
    pushLink('project', l.source, l.target, l.relationType);
  }
  for (const l of personalGraph?.links ?? []) {
    const source = personalIdMap.get(l.source) ?? l.source;
    const target = personalIdMap.get(l.target) ?? l.target;
    pushLink('personal', source, target, l.relationType);
  }

  const totalCandidates =
    (projectGraph?.totalCandidates ?? 0) + (personalGraph?.totalCandidates ?? 0);
  const truncated =
    Boolean(projectGraph?.truncated) || Boolean(personalGraph?.truncated);

  return {
    mode: 'fusion',
    nodeCap,
    truncated,
    totalCandidates,
    vaults: { project: hasProject, personal: Boolean(personalGraph) },
    nodes,
    links,
  };
}

function titleTypeKey(title: string, type: string): string {
  return `${title.trim().toLowerCase()}\u0000${type}`;
}
