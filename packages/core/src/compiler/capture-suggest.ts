import {
  hasConflictKeyword,
  titleSimilarity,
  type FreshnessJudge,
  type PairText,
} from '@kmind/freshness-judge';
import {
  CAPTURE_SUGGEST_VERSION,
  CaptureSuggestReportSchema,
  type AssetLink,
  type CaptureSuggestReport,
  type CaptureSuggestion,
  type CodeAnchor,
  type KnowledgeAsset,
  type KnowledgeType,
} from '@kmind/shared';
import type { SqliteStore } from '../storage/sqlite-store.js';
import type { Vault } from '../storage/vault.js';
import type { AssetTypeRegistry } from '../asset-types/registry.js';
import { HeuristicClassifier } from './classifier.js';
import {
  assessCaptureQuality,
  hasCodeCitation,
  isOverviewTitle,
} from './capture-quality.js';
import { fulltextSearch } from '../query/fulltext.js';
import { appendFreshnessAudit } from '../observability/freshness-audit.js';
import { loadFreshnessRuntime } from '../lifecycle/freshness-runtime.js';
import {
  collectWriteConflicts,
  finalizeWriteValue,
} from './write-value.js';
import { loadFeatureTreeInventory } from '../query/content-inventory.js';

export interface CaptureSuggestInput {
  content: string;
  title: string;
  project: string;
  type?: KnowledgeType;
  related?: string[];
  links?: AssetLink[];
  anchors?: Array<{ file?: string; symbol?: string; kind?: string; line?: number }>;
  /** DigTask id when capturing from bootstrap; used with bootstrapCandidateType. */
  bootstrapTask?: string;
  /** DigTask.candidateType from BootstrapPlan (hint only). */
  bootstrapCandidateType?: KnowledgeType;
}

export interface CaptureSuggestDeps {
  store: SqliteStore;
  assetTypes?: AssetTypeRegistry;
  /** When set, loads judge weights and writes audit/freshness. */
  vault?: Vault;
  /** `null` forces rules. Omit with `vault` to load the artifact. */
  judge?: FreshnessJudge | null;
  dedupThreshold?: number;
  supersedeScore?: number;
  modelConfidence?: number;
  auditDir?: string;
}

/**
 * Build deterministic capture suggestions (ADR-002). No LLM; no silent rewrite.
 */
export async function buildCaptureSuggestions(
  input: CaptureSuggestInput,
  deps: CaptureSuggestDeps,
): Promise<CaptureSuggestReport> {
  const title = input.title.trim();
  const project = input.project.trim();
  const content = input.content;
  const related = [...(input.related ?? [])];
  const links = [...(input.links ?? [])];
  const anchors = normalizeAnchors(input.anchors);
  const runtime = deps.vault ? await loadFreshnessRuntime(deps.vault) : null;
  const judge = deps.judge !== undefined ? deps.judge : (runtime?.judge ?? null);
  const dedupThreshold = deps.dedupThreshold ?? runtime?.dedupThreshold ?? 0.92;
  const supersedeScore = deps.supersedeScore ?? runtime?.supersedeScore ?? 0.55;
  const modelConfidence =
    deps.modelConfidence ?? runtime?.modelConfidence ?? 0.75;
  const auditDir = deps.auditDir ?? deps.vault?.auditDir;

  const classifier = new HeuristicClassifier(deps.assetTypes);
  // Heuristic WITHOUT typeHint — typeHint would short-circuit and hide mislabels.
  const heuristic = await classifier.classify({
    title,
    content,
    rawPath: 'manual/suggest',
  });
  const patternType = detectTypeFromContent(`${title}\n${content}`);
  const suggestedType = pickSuggestedType(heuristic.type, heuristic.confidence, patternType);
  const type = input.type ?? suggestedType ?? heuristic.type;

  const suggestions: CaptureSuggestion[] = [];
  let seq = 1;
  const nextId = (kind: string) => `sug-${kind}-${seq++}`;

  // —— Duplicates and freshness ——
  const hits = await fulltextSearch(deps.store, {
    query: title.slice(0, 120) || content.slice(0, 80),
    project,
    limit: 8,
  });
  for (const h of hits.slice(0, 8)) {
    const sim = titleSimilarity(title, h.asset.title);
    const sameTitle = normalizeTitle(h.asset.title) === normalizeTitle(title);
    const keywordHit = hasConflictKeyword(`${title}\n${content}`);
    const candidateText = `${h.asset.context.decision}\n${h.asset.body}`.slice(0, 500);
    const differs =
      normalizeTitle(candidateText) !== normalizeTitle(content.slice(0, 500));
    let rule: 'duplicate' | 'supersede' | 'none' = 'none';
    if (sameTitle || sim >= dedupThreshold) {
      rule = 'duplicate';
      suggestions.push({
        id: nextId('dup'),
        kind: 'duplicate',
        decidedBy: 'rule',
        message: `疑似重复：${h.asset.id}「${h.asset.title}」(title=${sim.toFixed(2)}) — 确认后可跳过新建或 supersedes`,
        confidence: Math.min(0.95, 0.5 + sim * 0.4),
        apply: {
          skipCapture: true,
          preferExistingId: h.asset.id,
          related: related.includes(h.asset.id) ? undefined : [h.asset.id],
        },
      });
    } else if (sim >= supersedeScore && keywordHit && differs) {
      rule = 'supersede';
      suggestions.push({
        id: nextId('fresh'),
        kind: 'freshness',
        decidedBy: 'rule',
        message: `建议用新卡 supersedes ${h.asset.id}「${h.asset.title}」— 确认后再 capture，不会自动改旧卡`,
        confidence: Math.min(0.9, 0.55 + sim * 0.3),
        apply: {
          links: [{ id: h.asset.id, relation: 'supersedes' }],
        },
      });
    }

    let modelLabel: string | undefined;
    let modelScore: number | undefined;
    if (judge && rule === 'none') {
      const pred = judge.score(toPair(title, content, project, type, h.asset));
      modelLabel = pred.label;
      modelScore = pred.confidence;
      if (pred.label !== 'unrelated' && pred.confidence >= modelConfidence) {
        suggestions.push({
          id: nextId('fresh'),
          kind: 'freshness',
          decidedBy: 'model',
          message: `模型判定 ${pred.label}（${pred.confidence.toFixed(2)}）相对 ${h.asset.id}「${h.asset.title}」— 确认后再写入`,
          confidence: pred.confidence,
          apply:
            pred.label === 'duplicate'
              ? { skipCapture: true, preferExistingId: h.asset.id }
              : { links: [{ id: h.asset.id, relation: 'supersedes' }] },
        });
      }
    } else if (judge && rule !== 'none') {
      const pred = judge.score(toPair(title, content, project, type, h.asset));
      modelLabel = pred.label;
      modelScore = pred.confidence;
    }

    if (auditDir && (rule !== 'none' || modelLabel)) {
      await appendFreshnessAudit(auditDir, {
        kind: 'suggestion',
        project,
        title,
        candidateId: h.asset.id,
        rule,
        keywordHit,
        modelLabel,
        modelConfidence: modelScore,
        decidedBy: rule === 'none' ? (modelLabel && modelLabel !== 'unrelated' && (modelScore ?? 0) >= modelConfidence ? 'model' : undefined) : 'rule',
      });
    }
  }

  // —— Type ——
  if (!input.type) {
    if (suggestedType && (heuristic.confidence >= 0.65 || patternType)) {
      suggestions.push({
        id: nextId('type'),
        kind: 'type',
        message: `建议 type=${suggestedType}（启发式 ${heuristic.confidence.toFixed(2)}${patternType ? `；正文模式→${patternType}` : ''}）— 请显式传入 type，禁止默认 architecture_design`,
        confidence: Math.max(heuristic.confidence, patternType ? 0.8 : 0),
        apply: { type: suggestedType },
      });
    } else {
      suggestions.push({
        id: nextId('type'),
        kind: 'type',
        message:
          '未传 type：请先 kmind_asset_types 选类型再 capture；禁止默认 architecture_design',
        confidence: 0.85,
        apply: {},
      });
    }
  } else if (
    suggestedType &&
    suggestedType !== input.type &&
    (heuristic.confidence >= 0.75 || Boolean(patternType))
  ) {
    suggestions.push({
      id: nextId('type'),
      kind: 'type',
      message: `传入 type=${input.type}，正文更像 ${suggestedType}${patternType ? `（模式命中）` : `（${heuristic.confidence.toFixed(2)}）`} — 请改 type 并换 scaffold，勿套架构三件套`,
      confidence: Math.min(0.95, Math.max(heuristic.confidence, patternType ? 0.85 : 0) * 0.95),
      apply: { type: suggestedType },
    });
  } else if (
    input.type === 'architecture_design' &&
    patternType &&
    patternType !== 'architecture_design'
  ) {
    suggestions.push({
      id: nextId('type'),
      kind: 'type',
      message: `architecture_design 疑似误标：正文模式更像 ${patternType} — 请改 type 并按该类型 scaffold 重写`,
      confidence: 0.88,
      apply: { type: patternType },
    });
  }

  if (
    input.bootstrapCandidateType &&
    input.type &&
    input.bootstrapCandidateType !== input.type
  ) {
    const taskLabel = input.bootstrapTask?.trim() || 'DigTask';
    suggestions.push({
      id: nextId('type'),
      kind: 'type',
      message: `Bootstrap ${taskLabel} 建议 candidateType=${input.bootstrapCandidateType}，当前 type=${input.type} — 按 DigPacket 改 type（或明示降级原因）；勿默认同质 best_practice`,
      confidence: 0.82,
      apply: { type: input.bootstrapCandidateType },
    });
  }

  // —— Hub / related ——
  const peers = await deps.store.queryAssets({ project, limit: 200 });
  const hubs = peers.filter((a) => isOverviewTitle(a.title));
  if (peers.length > 0 && related.length === 0 && !isOverviewTitle(title)) {
    const hubIds = hubs.slice(0, 3).map((h) => h.id);
    if (hubIds.length > 0) {
      suggestions.push({
        id: nextId('hub'),
        kind: 'related_hub',
        message: `增量库建议挂到总览：${hubs
          .slice(0, 3)
          .map((h) => `${h.id}「${h.title}」`)
          .join('、')}`,
        confidence: 0.85,
        apply: { related: hubIds },
      });
    } else {
      suggestions.push({
        id: nextId('hub'),
        kind: 'related_hub',
        message:
          '本 project 已有卡但无总览标题；建议 related 挂邻卡，或先建薄总览',
        confidence: 0.6,
        apply: {},
      });
    }
  }

  // —— Typed links ——
  if (
    type === 'problem_solution' &&
    !links.some((l) => l.relation === 'solves')
  ) {
    const problems = peers.filter((a) => a.type === 'problem').slice(0, 5);
    if (problems.length > 0) {
      const top = problems[0]!;
      suggestions.push({
        id: nextId('link'),
        kind: 'link',
        message: `problem_solution 建议 links.solves → ${top.id}「${top.title}」`,
        confidence: 0.75,
        apply: {
          links: [{ id: top.id, relation: 'solves' }],
        },
      });
    }
  }
  if (type === 'outcome' && !links.some((l) => l.relation === 'verifies')) {
    const problems = peers.filter((a) => a.type === 'problem').slice(0, 5);
    if (problems.length > 0) {
      const top = problems[0]!;
      suggestions.push({
        id: nextId('link'),
        kind: 'link',
        message: `outcome 必须 verifies；候选 ${top.id}「${top.title}」`,
        confidence: 0.88,
        apply: {
          links: [{ id: top.id, relation: 'verifies' }],
        },
      });
    }
  }

  // —— Anchors ——
  const needsAnchors =
    type === 'architecture_design' ||
    type === 'tool_usage' ||
    type === 'code_snippet' ||
    type === 'process_spec' ||
    deps.assetTypes
      ?.get(type)
      ?.rules.some((r) => 'requireCodeCitation' in r && r.requireCodeCitation);
  if (needsAnchors && !hasCodeCitation(content, anchors)) {
    suggestions.push({
      id: nextId('anchors'),
      kind: 'anchors',
      message:
        '架构/流程/工具类缺代码锚点 — 先 Codegraph/读码，再传 anchors 或写 ## 代码锚点',
      confidence: 0.9,
      apply: {},
    });
  }

  // —— Quality preview ——
  const typeDef = deps.assetTypes?.get(type);
  const quality = assessCaptureQuality(content, type, {
    title,
    related: mergeIds(related, flattenRelated(suggestions)),
    links: mergeLinks(links, flattenLinks(suggestions)),
    anchors,
    incremental: peers.length > 0,
    hubIds: hubs.map((h) => h.id),
    typeDef,
  });
  if (!quality.ok) {
    for (const reason of quality.reasons.slice(0, 5)) {
      suggestions.push({
        id: nextId('quality'),
        kind: 'quality',
        message: reason,
        confidence: 0.95,
        apply: {},
      });
    }
  }
  const conflicts = await collectWriteConflicts(deps.store, peers, {
    title,
    body: content,
    project,
    links,
  });
  for (const reason of conflicts) {
    suggestions.push({
      id: nextId('quality'),
      kind: 'duplicate',
      message: reason,
      confidence: 0.95,
      apply: {},
    });
  }
  const writeValue = finalizeWriteValue(quality, conflicts, content, type);
  let featureGap: string | undefined;
  if (deps.vault) {
    const tree = await loadFeatureTreeInventory(deps.vault.root);
    const hay = `${title}\n${content}`.toLowerCase();
    const matched = tree.todos.filter((todo) =>
      todo
        .toLowerCase()
        .split(/\s+/)
        .filter((token) => token.length >= 2)
        .some((token) => hay.includes(token)),
    );
    featureGap = matched[0];
  }

  const proposed = buildProposed(type, related, links, anchors, suggestions);
  const proposedDef = deps.assetTypes?.get(proposed.type);
  const proposedCapture = {
    ...proposed,
    ...(proposedDef?.guidance
      ? { guidance: proposedDef.guidance.slice(0, 400) }
      : {}),
    ...(proposedDef?.scaffold
      ? { scaffold: proposedDef.scaffold.trim().slice(0, 500) }
      : {}),
  };
  const hints = [
    '向人展示 suggestions；确认后把 apply 字段（尤其 type）合并进 kmind_capture（回灌即确认）',
    '禁止默认 architecture_design；按 proposedCapture.guidance/scaffold 写正文',
    `写入价值分 ${writeValue.score}/100：场景、边界、可核对验证与去重共同决定是否值得入库`,
    ...quality.hints.slice(0, 3),
    ...(featureGap
      ? [
          `对照 FEATURE_TREE 待办：「${featureGap}」，capture 后把该行标 done 并写上资产 id`,
        ]
      : []),
  ];

  return CaptureSuggestReportSchema.parse({
    version: CAPTURE_SUGGEST_VERSION,
    title,
    project,
    type: proposed.type,
    suggestions,
    proposedCapture,
    hints,
  });
}

function normalizeTitle(t: string): string {
  return t.replace(/\s+/g, '').toLowerCase();
}

function toPair(
  title: string,
  content: string,
  project: string,
  type: KnowledgeType,
  asset: KnowledgeAsset,
): PairText {
  const decision = asset.context.decision?.trim();
  return {
    newTitle: title,
    newBody: content.slice(0, 500),
    newProject: project,
    newType: type,
    newTimestamp: new Date().toISOString(),
    candidateTitle: asset.title,
    candidateBody: (decision || asset.body).slice(0, 500),
    candidateProject: asset.project,
    candidateType: asset.type,
    candidateTimestamp: asset.timestamp,
  };
}

/** Content-pattern overrides when agents mislabel everything as architecture. */
function detectTypeFromContent(text: string): KnowledgeType | undefined {
  if (/踩坑|pitfall|gotcha|回归|误用|长驻未重启/i.test(text)) return 'pitfall';
  if (/##\s*症状|未解决|待排查|复现步骤|open\s*issue/i.test(text)) return 'problem';
  if (/##\s*结果|验证通过|实施结果|残留风险/i.test(text)) return 'outcome';
  if (/how to (use|run|install)|工具使用|cli\b.*安装|kmind\s+\w+/i.test(text)) {
    return 'tool_usage';
  }
  if (/checklist|流程规范|workflow|提交前必须/i.test(text)) return 'process_spec';
  if (/最佳实践|best practice/i.test(text)) return 'best_practice';
  return undefined;
}

function pickSuggestedType(
  heuristicType: KnowledgeType,
  confidence: number,
  patternType: KnowledgeType | undefined,
): KnowledgeType | undefined {
  if (patternType) return patternType;
  if (confidence >= 0.65 && heuristicType !== 'architecture_design') {
    return heuristicType;
  }
  if (confidence >= 0.8) return heuristicType;
  return undefined;
}

function normalizeAnchors(
  anchors: CaptureSuggestInput['anchors'],
): CodeAnchor[] {
  if (!anchors) return [];
  const out: CodeAnchor[] = [];
  for (const a of anchors) {
    if (!a.file?.trim()) continue;
    out.push({
      file: a.file.trim(),
      symbol: a.symbol,
      kind: a.kind,
      line: a.line,
      confidence: 1,
    });
  }
  return out;
}

function flattenRelated(suggestions: CaptureSuggestion[]): string[] {
  return suggestions.flatMap((s) => s.apply.related ?? []);
}

function flattenLinks(suggestions: CaptureSuggestion[]): AssetLink[] {
  return suggestions.flatMap((s) => s.apply.links ?? []);
}

function mergeIds(base: string[], extra: string[]): string[] {
  return [...new Set([...base, ...extra])];
}

function mergeLinks(base: AssetLink[], extra: AssetLink[]): AssetLink[] {
  const key = (l: AssetLink) => `${l.relation}:${l.id}`;
  const map = new Map(base.map((l) => [key(l), l]));
  for (const l of extra) map.set(key(l), l);
  return [...map.values()];
}

function buildProposed(
  type: KnowledgeType,
  related: string[],
  links: AssetLink[],
  anchors: CodeAnchor[],
  suggestions: CaptureSuggestion[],
): {
  type: KnowledgeType;
  related: string[];
  links: AssetLink[];
  anchors: CodeAnchor[];
} {
  let nextType = type;
  let nextRelated = [...related];
  let nextLinks = [...links];
  const nextAnchors = [...anchors];

  for (const s of suggestions) {
    if (s.apply.skipCapture) continue;
    if (s.confidence < 0.7) continue;
    if (s.apply.type) nextType = s.apply.type;
    if (s.apply.related) {
      nextRelated = mergeIds(nextRelated, s.apply.related);
    }
    if (s.apply.links) {
      nextLinks = mergeLinks(nextLinks, s.apply.links);
    }
    if (s.apply.anchors) {
      for (const a of s.apply.anchors) {
        if (!nextAnchors.some((x) => x.file === a.file && x.symbol === a.symbol)) {
          nextAnchors.push(a);
        }
      }
    }
  }

  return {
    type: nextType,
    related: nextRelated,
    links: nextLinks,
    anchors: nextAnchors,
  };
}
