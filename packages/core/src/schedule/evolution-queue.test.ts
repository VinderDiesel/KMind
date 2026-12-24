import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createKnowledgeAsset, resetFactoryCounters } from '@kmind/shared';
import { createVault } from '../storage/vault.js';
import { SqliteStore } from '../storage/sqlite-store.js';
import { appendRecallFeedback } from '../observability/recall-feedback.js';
import {
  loadEvolutionQueue,
  runEvolutionScan,
  updateEvolutionTodoStatus,
} from './evolution-queue.js';

describe('evolution queue', () => {
  let dir: string;
  let store: SqliteStore;
  let vaultRoot: string;

  beforeEach(async () => {
    resetFactoryCounters();
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-evo-'));
    vaultRoot = path.join(dir, 'vault');
    const vault = createVault(vaultRoot);
    await vault.init();
    store = new SqliteStore(vault.indexPath);
    await store.migrate();
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('given project assets when scan then persists open todos', async () => {
    const vault = createVault(vaultRoot);
    await store.upsertAsset(
      createKnowledgeAsset({
        id: 'k-2026-10-30-200',
        title: '问数知识总览',
        type: 'architecture_design',
        project: 'demo',
        body: '## 导航\nthin hub\n',
        related: [],
      }),
    );
    const { queue, path: qpath } = await runEvolutionScan(vault, store);
    expect(qpath).toContain('evolution-queue.json');
    expect(queue.version).toBe('1');
    expect(queue.summary.projects).toBe(1);
    expect(queue.summary.open).toBeGreaterThan(0);
    const loaded = await loadEvolutionQueue(vault);
    expect(loaded.summary.open).toBe(queue.summary.open);
  });

  it('given open DigTask when evolution scan then item has digTaskId and groupLabel', async () => {
    const repo = mkdtempSync(path.join(tmpdir(), 'kmind-evo-repo-'));
    const src = path.join(repo, 'packages', 'core', 'src');
    mkdirSync(src, { recursive: true });
    writeFileSync(
      path.join(src, 'storage.ts'),
      'export function createVault() {}\n',
      'utf8',
    );
    const projectVaultRoot = path.join(repo, '.kmind-knowledge');
    const vault = createVault(projectVaultRoot);
    await vault.init();
    const repoStore = new SqliteStore(vault.indexPath);
    await repoStore.migrate();
    await repoStore.upsertAsset(
      createKnowledgeAsset({
        id: 'k-2026-11-18-300',
        title: 'demo 总览',
        type: 'architecture_design',
        project: 'demo',
        body: '## 导航\nthin hub\n',
      }),
    );
    try {
      const { queue } = await runEvolutionScan(vault, repoStore);
      const boot = queue.items.find(
        (i) => i.source === 'bootstrap' && i.code === 'dig_task',
      );
      expect(boot?.digTaskId).toMatch(/^dig-/);
      expect(boot?.groupLabel).toBeTruthy();
      expect(boot?.nextAction).toContain('bootstrapTask=');
    } finally {
      repoStore.close();
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it('given ack done when rescan then preserves done status for same id', async () => {
    const vault = createVault(vaultRoot);
    await store.upsertAsset(
      createKnowledgeAsset({
        id: 'k-2026-10-30-201',
        title: '问数知识总览',
        type: 'architecture_design',
        project: 'demo',
        body: '## 导航\nthin\n',
      }),
    );
    const first = await runEvolutionScan(vault, store);
    const openId = first.queue.items.find((i) => i.status === 'open')?.id;
    expect(openId).toBeTruthy();
    await updateEvolutionTodoStatus(vault, openId!, 'done');
    const second = await runEvolutionScan(vault, store);
    const again = second.queue.items.find((i) => i.id === openId);
    expect(again?.status).toBe('done');
  });

  it('given caused recall feedback when scan then one feedback todo per group and ack preserved', async () => {
    const vault = createVault(vaultRoot);
    const now = new Date().toISOString();
    await appendRecallFeedback(vault.auditDir, {
      useful: false,
      focusId: 'k-2026-11-18-001-aaaa',
      query: '预算裁剪',
      cause: 'missing_content',
      project: 'demo',
      timestamp: now,
    });
    await appendRecallFeedback(vault.auditDir, {
      useful: false,
      focusId: 'k-2026-11-18-002-bbbb',
      query: '预算裁剪',
      cause: 'missing_content',
      project: 'demo',
      timestamp: now,
    });
    // No-cause feedback must not create a todo.
    await appendRecallFeedback(vault.auditDir, {
      useful: true,
      focusId: 'k-2026-11-18-003-cccc',
      timestamp: now,
    });

    const first = await runEvolutionScan(vault, store);
    const feedbackTodos = first.queue.items.filter(
      (i) => i.source === 'feedback',
    );
    expect(feedbackTodos).toHaveLength(1);
    const todo = feedbackTodos[0]!;
    expect(todo.severity).toBe('high');
    expect(todo.code).toBe('missing_content');
    expect(todo.cause).toBe('missing_content');
    expect(todo.project).toBe('demo');
    expect(todo.message).toContain('×2');
    expect(todo.message).toContain('k-2026-11-18-001-aaaa');
    expect(todo.message).toContain('k-2026-11-18-002-bbbb');
    expect(todo.nextAction).toContain('kmind capture --project demo');

    await updateEvolutionTodoStatus(vault, todo.id, 'done');
    const second = await runEvolutionScan(vault, store);
    const again = second.queue.items.find((i) => i.id === todo.id);
    expect(again?.status).toBe('done');
  });

  it('given empty acceptance questions when scan then content todo has rewrite packet', async () => {
    const vault = createVault(vaultRoot);
    writeFileSync(
      path.join(vaultRoot, 'FEATURE_TREE.md'),
      '## D. 验收题单\n\n1.\n2.\n',
    );
    await store.upsertAsset(
      createKnowledgeAsset({
        id: 'k-2026-10-30-202',
        title: '问数知识总览',
        type: 'architecture_design',
        project: 'demo',
        body: '## 导航\nthin hub\n',
      }),
    );
    const { queue } = await runEvolutionScan(vault, store);
    const todo = queue.items.find(
      (i) => i.source === 'content' && i.code === 'answer_gap',
    );
    expect(todo?.rewritePacket?.kind).toBe('answer_gap');
    expect(todo?.rewritePacket?.evidenceRule).toContain('禁止编造');
  });

  it('given no feedback when scan then zero feedback todos', async () => {
    const vault = createVault(vaultRoot);
    const { queue } = await runEvolutionScan(vault, store);
    expect(queue.items.filter((i) => i.source === 'feedback')).toHaveLength(0);
  });
});
