import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  BOOTSTRAP_TREE_END,
  BOOTSTRAP_TREE_START,
} from './apply-feature-tree.js';

/**
 * FEATURE_TREE.md as the Agent table of contents (P1-7):
 * - row-level status updates right after a capture (no LLM, deterministic)
 * - merged loading when the tree is sharded by hub
 * - size-gated sharding into `feature-tree/<hub-slug>.md`
 * The bootstrap guide block (`kmind:bootstrap:*` markers) always stays in the
 * main file so `applyBootstrapPlanToFeatureTree` keeps working on shards too.
 */

export const FEATURE_TREE_FILENAME = 'FEATURE_TREE.md';
export const FEATURE_TREE_SHARD_DIRNAME = 'feature-tree';
/** Sharding threshold (lines of the main file). */
export const FEATURE_TREE_MAX_LINES = 2000;

export type MarkTaskResult =
  | 'updated'
  | 'unchanged'
  | 'absent'
  | 'task_not_found';

/**
 * Flip the dig-table row anchored by `[taskId]` to done and record `assetId`.
 * Row shape produced by applyBootstrapPlanToFeatureTree:
 * `| group: titleHint [taskId] | candidateType | paths | status |`
 */
export async function markFeatureTreeTaskDone(
  vaultRoot: string,
  taskId: string,
  assetId?: string,
): Promise<MarkTaskResult> {
  const mainPath = path.join(vaultRoot, FEATURE_TREE_FILENAME);
  let raw: string;
  try {
    raw = await fs.readFile(mainPath, 'utf8');
  } catch {
    return 'absent';
  }
  const lines = raw.split('\n');
  const idx = lines.findIndex(
    (l) => l.includes('|') && l.includes(`[${taskId}]`),
  );
  if (idx === -1) return 'task_not_found';
  const cells = lines[idx]!.split('|').map((c) => c.trim());
  // ['', title, type, paths, status, '']
  if (cells.length < 6) return 'task_not_found';
  const done = assetId ? `done \`${assetId}\`` : 'done';
  if (cells[4] === done) return 'unchanged';
  cells[4] = done;
  lines[idx] = `| ${cells.slice(1, 5).join(' | ')} |`;
  await fs.writeFile(mainPath, lines.join('\n'), 'utf8');
  return 'updated';
}

/**
 * Full tree text = main file + shard files (sorted). Consumers that match
 * rows (gap guidance, digest) must use this instead of reading the main file.
 */
export async function loadFeatureTreeText(vaultRoot: string): Promise<string> {
  let main = '';
  try {
    main = await fs.readFile(
      path.join(vaultRoot, FEATURE_TREE_FILENAME),
      'utf8',
    );
  } catch {
    return '';
  }
  const shardDir = path.join(vaultRoot, FEATURE_TREE_SHARD_DIRNAME);
  let shardTexts: string[] = [];
  try {
    const entries = (await fs.readdir(shardDir))
      .filter((f) => f.endsWith('.md'))
      .sort();
    shardTexts = await Promise.all(
      entries.map((f) => fs.readFile(path.join(shardDir, f), 'utf8')),
    );
  } catch {
    /* unsharded */
  }
  return shardTexts.length > 0
    ? `${main}\n${shardTexts.join('\n')}`
    : main;
}

/** Convenience for callers that only hold the main-file path. */
export async function loadFeatureTreeTextFromPath(
  mainPath: string,
): Promise<string> {
  return loadFeatureTreeText(path.dirname(mainPath));
}

export interface ShardResult {
  sharded: boolean;
  shards: string[];
}

/**
 * When the main file exceeds `maxLines`, move every `## ` section OUTSIDE the
 * bootstrap guide block into `feature-tree/<slug>.md`, leaving a one-level
 * index in the main file. Idempotent; guide block never moves.
 */
export async function shardFeatureTree(
  vaultRoot: string,
  options: { maxLines?: number } = {},
): Promise<ShardResult> {
  const maxLines = options.maxLines ?? FEATURE_TREE_MAX_LINES;
  const mainPath = path.join(vaultRoot, FEATURE_TREE_FILENAME);
  let raw: string;
  try {
    raw = await fs.readFile(mainPath, 'utf8');
  } catch {
    return { sharded: false, shards: [] };
  }
  const lines = raw.split('\n');
  if (lines.length <= maxLines) return { sharded: false, shards: [] };

  const guideStart = lines.findIndex((l) => l.includes(BOOTSTRAP_TREE_START));
  const guideEnd = lines.findIndex((l) => l.includes(BOOTSTRAP_TREE_END));

  const kept: string[] = [];
  const sections: Array<{ title: string; lines: string[] }> = [];
  let current: { title: string; lines: string[] } | null = null;
  lines.forEach((line, i) => {
    const inGuide =
      guideStart !== -1 &&
      guideEnd !== -1 &&
      i >= guideStart &&
      i <= guideEnd;
    if (!inGuide && /^##\s/.test(line)) {
      current = { title: line.replace(/^##\s+/, '').trim(), lines: [line] };
      sections.push(current);
      return;
    }
    if (current && !inGuide) {
      current.lines.push(line);
      return;
    }
    // Guide block and pre-heading content stay in the main file; a section
    // that runs into the guide is terminated there.
    if (current && inGuide) current = null;
    kept.push(line);
  });

  if (sections.length === 0) return { sharded: false, shards: [] };

  const shardDir = path.join(vaultRoot, FEATURE_TREE_SHARD_DIRNAME);
  await fs.mkdir(shardDir, { recursive: true });
  const indexLines: string[] = [];
  const written: string[] = [];
  for (const sec of sections) {
    const slug = slugifyHub(sec.title);
    const shardPath = path.join(shardDir, `${slug}.md`);
    await fs.writeFile(
      shardPath,
      `${sec.lines.join('\n').trimEnd()}\n`,
      'utf8',
    );
    indexLines.push(`- [${sec.title}](${FEATURE_TREE_SHARD_DIRNAME}/${slug}.md)`);
    written.push(shardPath);
  }
  const next = `${kept.join('\n').trimEnd()}\n\n## 目录（已分片）\n\n${indexLines.join('\n')}\n`;
  await fs.writeFile(mainPath, next, 'utf8');
  return { sharded: true, shards: written };
}

function slugifyHub(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
  return slug.length > 0 ? slug.slice(0, 60) : 'hub';
}
