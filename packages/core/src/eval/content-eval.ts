import type { KnowledgeAsset } from '@kmind/shared';
import type { SqliteStore } from '../storage/sqlite-store.js';
import { buildContextPack } from '../query/context-pack.js';
import {
  inventoryProjectContent,
  loadFeatureTreeInventory,
} from '../query/content-inventory.js';
import { extractPatternSections, isPatternTransferableType } from '../experience/pattern-contract.js';

/** Content acceptance result for one FEATURE_TREE question. */
export interface ContentEvalCase {
  question: string;
  answered: boolean;
  focusId: string | null;
  boundaryPresent: boolean;
}

/** Vault content gate: answer rate and contract pass rate. */
export interface ContentEvalReport {
  project: string;
  cases: ContentEvalCase[];
  answerRate: number;
  contractPassRate: number;
  caseClosedRate: number;
  pass: boolean;
  failures: string[];
}

const DEFAULT_GATE = {
  answerRate: 0.8,
  contractPassRate: 0.8,
};

/**
 * Score FEATURE_TREE acceptance questions and content contracts.
 * Does not rewrite cards. Empty question lists fail the gate.
 */
export async function runContentEval(options: {
  store: SqliteStore;
  vaultRoot: string;
  project: string;
  assets?: KnowledgeAsset[];
}): Promise<ContentEvalReport> {
  const project = options.project.trim();
  const assets =
    options.assets ??
    (await options.store.queryAssets({ project, limit: 100_000 }));
  const tree = await loadFeatureTreeInventory(options.vaultRoot);
  const inventory = inventoryProjectContent(assets, {
    project,
    featureTree: tree,
  });

  const cases: ContentEvalCase[] = [];
  for (const question of tree.questions) {
    const pack = await buildContextPack(options.store, {
      query: question,
      project,
      detail: 'brief',
    });
    const focus = pack.focus;
    const full = focus ? await options.store.getAsset(focus.id) : null;
    const transferable = full
      ? isPatternTransferableType(full.type)
      : false;
    const sections = full ? extractPatternSections(full.body) : {};
    const boundaryPresent = transferable
      ? Boolean(sections.boundary?.trim())
      : Boolean(focus);
    cases.push({
      question,
      answered: Boolean(focus),
      focusId: focus?.id ?? null,
      boundaryPresent,
    });
  }

  const answerRate =
    cases.length === 0
      ? 0
      : cases.filter((c) => c.answered && c.boundaryPresent).length / cases.length;

  const transferable = assets.filter(
    (a) =>
      a.project === project &&
      a.status !== 'deprecated' &&
      isPatternTransferableType(a.type),
  );
  const contractFails = inventory.gaps.filter(
    (g) => g.kind === 'contract_gap' && g.severity === 'medium',
  ).length;
  const contractPassRate =
    transferable.length === 0
      ? 1
      : Math.max(0, (transferable.length - contractFails) / transferable.length);

  const solutions = assets.filter(
    (a) => a.project === project && a.type === 'problem_solution',
  );
  const caseFails = inventory.gaps.filter((g) => g.kind === 'case_gap').length;
  const caseClosedRate =
    solutions.length === 0
      ? 1
      : Math.max(0, (solutions.length - caseFails) / solutions.length);

  const failures: string[] = [];
  if (tree.questions.length === 0) {
    failures.push('acceptance questions empty');
  }
  if (answerRate < DEFAULT_GATE.answerRate) {
    failures.push(
      `answerRate ${answerRate.toFixed(3)} < ${DEFAULT_GATE.answerRate}`,
    );
  }
  if (contractPassRate < DEFAULT_GATE.contractPassRate) {
    failures.push(
      `contractPassRate ${contractPassRate.toFixed(3)} < ${DEFAULT_GATE.contractPassRate}`,
    );
  }

  return {
    project,
    cases,
    answerRate: round3(answerRate),
    contractPassRate: round3(contractPassRate),
    caseClosedRate: round3(caseClosedRate),
    pass: failures.length === 0,
    failures,
  };
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
