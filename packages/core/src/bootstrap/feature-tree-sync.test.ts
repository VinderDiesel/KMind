import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyBootstrapPlanToFeatureTree,
  loadFeatureTreeText,
  markFeatureTreeTaskDone,
  shardFeatureTree,
} from './index.js';
import type { BootstrapPlan } from '@kmind/shared';

const tmpDirs: string[] = [];

async function mkVault(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-ftree-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tmpDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

function planWith(taskId: string, label: string): BootstrapPlan {
  return {
    version: '1',
    generatedAt: '2026-11-18T00:00:00.000Z',
    project: 'demo',
    groups: [
      {
        label,
        priority: 10,
        tasks: [
          {
            id: taskId,
            titleHint: `${taskId} 深挖`,
            candidateType: 'architecture_design',
            paths: ['packages/core/src/query'],
            suggestedAnchors: [],
            status: 'todo',
          },
        ],
      },
    ],
    stats: { groups: 1, tasks: 1, done: 0, todo: 1 },
  } as unknown as BootstrapPlan;
}

describe('markFeatureTreeTaskDone', () => {
  it('given dig row when mark done then status and assetId updated', async () => {
    const root = await mkVault();
    const tree = applyBootstrapPlanToFeatureTree(
      '# Feature tree\n',
      planWith('dig-a', '查询/上下文'),
    );
    await fs.writeFile(path.join(root, 'FEATURE_TREE.md'), tree.next, 'utf8');

    const result = await markFeatureTreeTaskDone(
      root,
      'dig-a',
      'k-2026-11-18-001-abcd',
    );
    expect(result).toBe('updated');
    const raw = await fs.readFile(path.join(root, 'FEATURE_TREE.md'), 'utf8');
    expect(raw).toContain(`[dig-a]`);
    expect(raw).toContain('done `k-2026-11-18-001-abcd`');

    const again = await markFeatureTreeTaskDone(
      root,
      'dig-a',
      'k-2026-11-18-001-abcd',
    );
    expect(again).toBe('unchanged');
  });

  it('given absent tree or unknown task then no crash', async () => {
    const root = await mkVault();
    expect(await markFeatureTreeTaskDone(root, 'dig-x')).toBe('absent');
    await fs.writeFile(path.join(root, 'FEATURE_TREE.md'), '# empty\n', 'utf8');
    expect(await markFeatureTreeTaskDone(root, 'dig-x')).toBe('task_not_found');
  });
});

describe('shardFeatureTree + loadFeatureTreeText', () => {
  it('given oversized tree when shard then sections move out and guide stays', async () => {
    const root = await mkVault();
    const guide = applyBootstrapPlanToFeatureTree(
      '# Feature tree\n',
      planWith('dig-a', '查询/上下文'),
    ).next;
    const filler = (name: string): string =>
      `## ${name}\n\n${Array.from({ length: 900 }, (_, i) => `- ${name} line ${i}`).join('\n')}\n\n`;
    await fs.writeFile(
      path.join(root, 'FEATURE_TREE.md'),
      `${guide}\n${filler('召回')}${filler('沉淀')}`,
      'utf8',
    );

    const result = await shardFeatureTree(root, { maxLines: 1200 });
    expect(result.sharded).toBe(true);
    expect(result.shards).toHaveLength(2);

    const main = await fs.readFile(
      path.join(root, 'FEATURE_TREE.md'),
      'utf8',
    );
    expect(main).toContain('kmind:bootstrap-dig-tasks:start');
    expect(main).toContain('kmind:bootstrap-dig-tasks:end');
    expect(main).toContain('[dig-a]');
    expect(main).toContain('目录（已分片）');
    expect(main).toContain('(feature-tree/');

    // Merged text still contains everything (gap matching unaffected).
    const merged = await loadFeatureTreeText(root);
    expect(merged).toContain('召回 line 899');
    expect(merged).toContain('沉淀 line 0');

    // Guide block application keeps working on the sharded main file.
    const reapplied = applyBootstrapPlanToFeatureTree(
      main,
      planWith('dig-b', '查询/上下文'),
    );
    expect(reapplied.rowsWritten).toBe(1);
  });

  it('given small tree when shard then untouched', async () => {
    const root = await mkVault();
    await fs.writeFile(
      path.join(root, 'FEATURE_TREE.md'),
      '# small\n\n## hub\n- a\n',
      'utf8',
    );
    const result = await shardFeatureTree(root, { maxLines: 2000 });
    expect(result.sharded).toBe(false);
  });
});
