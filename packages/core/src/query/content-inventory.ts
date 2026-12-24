import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { KnowledgeAsset } from '@kmind/shared';
import { isOverviewTitle } from '../compiler/capture-quality.js';
import {
  assessPatternContract,
  extractPatternSections,
  isPatternTransferableType,
} from '../experience/pattern-contract.js';
import type { CoverageIssue, CoverageReport } from './coverage.js';

/** FEATURE_TREE.md lives at the vault root. */
export const FEATURE_TREE_FILENAME = 'FEATURE_TREE.md';

export type ContentGapKind =
  | 'contract_gap'
  | 'duplicate_gap'
  | 'case_gap'
  | 'unlinked_detail'
  | 'answer_gap'
  | 'feature_tree_todo'
  | 'unapplied_gap';

/** One readonly content gap. Diagnosis only — never rewrites a card. */
export interface ContentGap {
  kind: ContentGapKind;
  severity: 'high' | 'medium' | 'low';
  assetId?: string;
  message: string;
  /** Sections or links the rewrite must supply. */
  missing: string[];
}

/** Read-only rewrite instructions for one gap. */
export interface RewritePacket {
  kind: ContentGapKind;
  assetId?: string;
  missing: string[];
  suggestedLinks: Array<{ id: string; relation: string }>;
  evidenceRule: string;
  nextAction: string;
}

export interface FeatureTreeInventory {
  present: boolean;
  todos: string[];
  questions: string[];
}

export interface ContentInventory {
  project: string;
  gaps: ContentGap[];
  answerability: { score: number; issues: ContentGap[] };
  usefulness: { score: number; issues: ContentGap[] };
  featureTree: FeatureTreeInventory;
}

const ANSWER_STOP = new Set([
  '怎么',
  '如何',
  '什么',
  '是否',
  'the',
  'and',
  'for',
]);

/**
 * Parse FEATURE_TREE todos and acceptance questions.
 * Example rows and blank numbered items are ignored.
 */
export function parseFeatureTreeInventory(markdown: string): FeatureTreeInventory {
  const todos: string[] = [];
  const questions: string[] = [];
  let inQuestions = false;
  let inBootstrap = false;
  for (const raw of markdown.split('\n')) {
    const line = raw.trim();
    if (line.includes('kmind:bootstrap-dig-tasks:start')) {
      inBootstrap = true;
      continue;
    }
    if (line.includes('kmind:bootstrap-dig-tasks:end')) {
      inBootstrap = false;
      continue;
    }
    if (inBootstrap) continue;
    if (/^##\s+/.test(line)) {
      inQuestions = /验收题/.test(line);
      continue;
    }
    if (inQuestions) {
      const q = line.match(/^\d+\.\s+(\S.*)$/);
      if (q?.[1]) questions.push(q[1].trim());
      continue;
    }
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').map((c) => c.trim()).filter(Boolean);
    if (cells.length === 1 && /^todo$/i.test(cells[0] ?? '')) {
      todos.push('空功能点行');
      continue;
    }
    if (cells.length < 2) continue;
    if (cells[0] === '功能点' || /^-+$/.test(cells[0] ?? '')) continue;
    const status = cells[cells.length - 1] ?? '';
    const title = cells[0] ?? '';
    if (!title || title.includes('示例')) continue;
    if (/\btodo\b/i.test(status)) todos.push(title);
  }
  return { present: true, todos, questions };
}

/**
 * Load FEATURE_TREE.md from a vault root. Missing file → present=false.
 */
export async function loadFeatureTreeInventory(
  vaultRoot: string,
): Promise<FeatureTreeInventory> {
  const file = path.join(vaultRoot, FEATURE_TREE_FILENAME);
  try {
    const markdown = await readFile(file, 'utf8');
    return parseFeatureTreeInventory(markdown);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      return { present: false, todos: [], questions: [] };
    }
    throw err;
  }
}

/**
 * Inventory completeness and usefulness gaps for one project.
 * Does not write cards or change coverage by itself.
 */
export function inventoryProjectContent(
  assets: KnowledgeAsset[],
  options: {
    project: string;
    featureTree?: FeatureTreeInventory;
    /** When set, an acceptance question fails if this returns false. */
    questionAnswered?: (question: string) => boolean;
  },
): ContentInventory {
  const project = options.project.trim();
  const scoped = assets.filter(
    (a) =>
      a.project === project &&
      a.status !== 'deprecated' &&
      !a.metadata?.supersededBy,
  );
  const gaps: ContentGap[] = [];
  const tree = options.featureTree ?? {
    present: false,
    todos: [],
    questions: [],
  };

  for (const asset of scoped) {
    if (!isPatternTransferableType(asset.type)) continue;
    const personalDraft =
      asset.project === 'personal' && asset.status === 'draft';
    const contract = assessPatternContract(asset.body, asset.type);
    const sections = extractPatternSections(asset.body);
    const missing: string[] = [];
    if (!contract.ok) missing.push('适用场景', '适用边界');
    if (!sections.verification?.trim()) missing.push('验证方式');
    if (missing.length === 0) continue;
    gaps.push({
      kind: 'contract_gap',
      severity: contract.ok || personalDraft ? 'low' : 'medium',
      assetId: asset.id,
      message: `可迁移卡缺 ${missing.join('、')}：${asset.title}`,
      missing,
    });
  }

  gaps.push(...findDuplicateDetails(scoped));
  gaps.push(...findCaseBreaks(scoped));

  const hubs = scoped.filter((a) => isOverviewTitle(a.title));
  const linked = new Set<string>();
  for (const hub of hubs) {
    for (const id of hub.related ?? []) linked.add(id);
    for (const link of hub.links ?? []) linked.add(link.id);
  }
  if (hubs.length > 0) {
    for (const asset of scoped) {
      if (isOverviewTitle(asset.title)) continue;
      if (linked.has(asset.id)) continue;
      const outbound =
        (asset.related?.length ?? 0) > 0 || (asset.links?.length ?? 0) > 0;
      if (outbound) continue;
      gaps.push({
        kind: 'unlinked_detail',
        severity: 'low',
        assetId: asset.id,
        message: `明细未挂入总览：${asset.title}`,
        missing: ['related'],
      });
    }
  }

  if (tree.present) {
    if (tree.questions.length === 0) {
      gaps.push({
        kind: 'answer_gap',
        severity: 'medium',
        message: '功能树验收题为空：补 5～20 个真实问题后再验收完整性',
        missing: ['验收题'],
      });
    }
    for (const question of tree.questions) {
      const answered = options.questionAnswered
        ? options.questionAnswered(question)
        : questionCoveredByAssets(question, scoped);
      if (answered) continue;
      gaps.push({
        kind: 'answer_gap',
        severity: 'medium',
        message: `验收题无法由现有卡回答：${question}`,
        missing: ['验收题'],
      });
    }
    for (const todo of tree.todos.slice(0, 20)) {
      gaps.push({
        kind: 'feature_tree_todo',
        severity: 'medium',
        message: `功能树仍为 todo：${todo}`,
        missing: ['功能树'],
      });
    }
  }

  const answerKinds = new Set<ContentGapKind>([
    'answer_gap',
    'feature_tree_todo',
    'duplicate_gap',
    'case_gap',
    'unlinked_detail',
  ]);
  const usefulKinds = new Set<ContentGapKind>(['contract_gap', 'case_gap']);
  const answerIssues = gaps.filter((g) => answerKinds.has(g.kind));
  const usefulIssues = gaps.filter((g) => usefulKinds.has(g.kind));

  return {
    project,
    gaps,
    answerability: {
      score: scoreGaps(answerIssues),
      issues: answerIssues,
    },
    usefulness: {
      score: scoreGaps(usefulIssues),
      issues: usefulIssues,
    },
    featureTree: tree,
  };
}

/**
 * Merge medium/high inventory gaps into a coverage report and recompute complete.
 */
export function applyContentInventory(
  report: CoverageReport,
  inventory: ContentInventory,
): CoverageReport {
  const extra: CoverageIssue[] = inventory.gaps
    .filter((g) => g.severity === 'medium' || g.severity === 'high')
    .map((g) => ({
      code: g.kind,
      severity: g.severity,
      ...(g.assetId ? { assetId: g.assetId } : {}),
      message: g.message,
    }));
  if (extra.length === 0) return report;
  const issues = [...report.issues, ...extra];
  const blocking = issues.filter(
    (i) => i.severity === 'high' || i.severity === 'medium',
  );
  const complete = blocking.length === 0 && report.metrics.detailCount + report.metrics.hubCount > 0;
  const nextActions = [...report.nextActions];
  if (extra.some((i) => i.code === 'contract_gap')) {
    nextActions.push('给可迁移卡补「## 适用场景」「## 适用边界」，缺验证的补「## 验证方式」');
  }
  if (extra.some((i) => i.code === 'duplicate_gap')) {
    nextActions.push('合并重复明细：保留一张，其余用 supersedes，禁止再写同文卡');
  }
  if (extra.some((i) => i.code === 'case_gap')) {
    nextActions.push('补案例闭环：problem ← solves — problem_solution ← verifies — outcome');
  }
  if (extra.some((i) => i.code === 'answer_gap' || i.code === 'feature_tree_todo')) {
    nextActions.push('补功能树 todo 与验收题，并用 pack 确认题单可答');
  }
  return {
    ...report,
    complete,
    issues,
    nextActions,
    summary: complete
      ? report.summary
      : `覆盖未完成：${blocking.length} 个高/中问题（共 ${issues.length}）。禁止对外宣称「知识已完整」——请按 nextActions 深挖，勿只刷新总览。`,
  };
}

/**
 * Build a read-only rewrite packet for one content gap.
 */
export function buildRewritePacket(gap: ContentGap): RewritePacket {
  const suggestedLinks: Array<{ id: string; relation: string }> = [];
  if (gap.kind === 'case_gap' && gap.assetId) {
    suggestedLinks.push({ id: gap.assetId, relation: 'solves' });
  }
  return {
    kind: gap.kind,
    ...(gap.assetId ? { assetId: gap.assetId } : {}),
    missing: gap.missing,
    suggestedLinks,
    evidenceRule: '只根据已有代码、命令输出或卡片正文改写；禁止编造验证结果',
    nextAction: gap.assetId
      ? `kmind_capture_suggest 后确认，再用新卡 supersedes ${gap.assetId}；不要直接覆盖旧正文`
      : '按缺口补卡或补功能树，确认后 capture；不要自动灌正文',
  };
}

/**
 * Find an existing card with the same title or a near-identical body.
 */
export function findNearDuplicate(
  peers: KnowledgeAsset[],
  input: { title: string; body: string; project: string; ignoreId?: string },
): KnowledgeAsset | undefined {
  const title = normalizeTitle(input.title);
  const body = normalizeBody(input.body);
  for (const peer of peers) {
    if (input.ignoreId && peer.id === input.ignoreId) continue;
    if (peer.project !== input.project || peer.status === 'deprecated') continue;
    if (peer.metadata?.supersededBy) continue;
    if (title && normalizeTitle(peer.title) === title) return peer;
    if (body.length >= 80 && jaccard(body, normalizeBody(peer.body)) >= 0.92) {
      return peer;
    }
  }
  return undefined;
}

/**
 * Require every solves link to point at an existing problem card.
 */
export function solvesLinkReason(
  links: Array<{ id: string; relation: string }>,
  resolve: (id: string) => KnowledgeAsset | undefined,
): string | null {
  const solves = links.filter((l) => l.relation === 'solves');
  if (solves.length === 0) return null;
  for (const link of solves) {
    const target = resolve(link.id);
    if (!target || target.type !== 'problem') {
      return `solves 必须指向已有 problem 卡：${link.id}`;
    }
  }
  return null;
}

/**
 * Reject a near-duplicate capture. Returns a reason, or null when unique.
 */
export function duplicateCaptureReason(
  peers: KnowledgeAsset[],
  input: { title: string; body: string; project: string; ignoreId?: string },
): string | null {
  const hit = findNearDuplicate(peers, input);
  if (!hit) return null;
  return `与已有卡重复：${hit.id}「${hit.title}」。请 supersedes 或合并，不要再写同文卡`;
}

function findDuplicateDetails(assets: KnowledgeAsset[]): ContentGap[] {
  const gaps: ContentGap[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < assets.length; i++) {
    const a = assets[i]!;
    if (isOverviewTitle(a.title)) continue;
    for (let j = i + 1; j < assets.length; j++) {
      const b = assets[j]!;
      if (isOverviewTitle(b.title)) continue;
      const sameTitle = normalizeTitle(a.title) === normalizeTitle(b.title);
      const nearBody =
        jaccard(normalizeBody(a.body), normalizeBody(b.body)) >= 0.92;
      if (!sameTitle && !nearBody) continue;
      const key = [a.id, b.id].sort().join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      gaps.push({
        kind: 'duplicate_gap',
        severity: 'medium',
        assetId: b.id,
        message: `明细重复：${a.id} 与 ${b.id}「${a.title}」`,
        missing: ['supersedes'],
      });
    }
  }
  return gaps;
}

function findCaseBreaks(assets: KnowledgeAsset[]): ContentGap[] {
  const gaps: ContentGap[] = [];
  const byId = new Map(assets.map((a) => [a.id, a]));
  const solved = new Set<string>();
  const verified = new Set<string>();
  for (const asset of assets) {
    for (const link of asset.links ?? []) {
      if (link.relation === 'solves') solved.add(link.id);
      if (link.relation === 'verifies') verified.add(link.id);
    }
  }
  for (const asset of assets) {
    if (asset.type === 'problem' && !solved.has(asset.id)) {
      gaps.push({
        kind: 'case_gap',
        severity: 'medium',
        assetId: asset.id,
        message: `problem 没有 solves 方案：${asset.title}`,
        missing: ['solves'],
      });
    }
    if (asset.type === 'problem_solution') {
      const solves = (asset.links ?? []).filter((l) => l.relation === 'solves');
      if (solves.length === 0) {
        gaps.push({
          kind: 'case_gap',
          severity: 'medium',
          assetId: asset.id,
          message: `problem_solution 未挂 solves：${asset.title}`,
          missing: ['solves'],
        });
        continue;
      }
      const problemId = solves[0]!.id;
      const problem = byId.get(problemId);
      if (!problem || problem.type !== 'problem') {
        gaps.push({
          kind: 'case_gap',
          severity: 'medium',
          assetId: asset.id,
          message: `solves 未指向已有 problem：${asset.title}`,
          missing: ['solves'],
        });
      } else if (!verified.has(problemId) && !verified.has(asset.id)) {
        gaps.push({
          kind: 'case_gap',
          severity: 'medium',
          assetId: asset.id,
          message: `方案尚无 outcome 验证：${asset.title}`,
          missing: ['verifies'],
        });
      }
    }
  }
  return gaps;
}

function questionCoveredByAssets(
  question: string,
  assets: KnowledgeAsset[],
): boolean {
  const tokens = questionTokens(question);
  if (tokens.length === 0) return false;
  return assets.some((asset) => {
    const hay = `${asset.title}\n${asset.body}`.toLowerCase();
    const hit = tokens.filter((t) => hay.includes(t)).length;
    return hit >= Math.min(2, tokens.length);
  });
}

function questionTokens(question: string): string[] {
  const lower = question.toLowerCase();
  const latin = lower.match(/[a-z0-9_./-]{2,}/g) ?? [];
  const hans = lower.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
  return [...latin, ...hans].filter((t) => !ANSWER_STOP.has(t));
}

function scoreGaps(gaps: ContentGap[]): number {
  const penalty = gaps.reduce((sum, g) => {
    if (g.severity === 'high') return sum + 25;
    if (g.severity === 'medium') return sum + 15;
    return sum + 5;
  }, 0);
  return Math.max(0, 100 - penalty);
}

function normalizeTitle(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, '');
}

function normalizeBody(body: string): string {
  return body.replace(/\s+/g, '');
}

function jaccard(a: string, b: string): number {
  if (!a || !b) return 0;
  const sa = grams(a);
  const sb = grams(b);
  let inter = 0;
  for (const g of sa) if (sb.has(g)) inter += 1;
  const union = sa.size + sb.size - inter;
  return union === 0 ? 0 : inter / union;
}

function grams(text: string): Set<string> {
  const out = new Set<string>();
  if (text.length < 2) {
    out.add(text);
    return out;
  }
  for (let i = 0; i < text.length - 1; i++) out.add(text.slice(i, i + 2));
  return out;
}
