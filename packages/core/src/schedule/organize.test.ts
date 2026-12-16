import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAssetTypeRegistry } from '../asset-types/registry.js';
import { loadOntology } from '../ontology/ontology-loader.js';
import { OntologyRegistry } from '../ontology/ontology-registry.js';
import { createVault } from '../storage/vault.js';
import { SqliteStore } from '../storage/sqlite-store.js';
import { runProjectOrganize } from './organize.js';

vi.mock('../knowledge-build/pipeline.js', () => ({
  runKnowledgeBuild: vi.fn(async () => ({
    project: 'demo',
    repoRoot: '/tmp',
    provider: 'test',
    model: 'test',
    dryRun: false,
    tasks: [],
    stats: { cardsCaptured: 99, cardsRejected: 0, tasksDone: 0 },
    durationMs: 1,
  })),
}));

import { runKnowledgeBuild } from '../knowledge-build/pipeline.js';

describe('runProjectOrganize', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-organize-'));
    vi.mocked(runKnowledgeBuild).mockClear();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function depsFor(vaultRoot: string) {
    const vault = createVault(vaultRoot);
    await vault.init();
    const store = new SqliteStore(vault.indexPath);
    await store.migrate();
    const registry = new OntologyRegistry();
    registry.load(await loadOntology(vault.ontologyDir));
    const assetTypes = await createAssetTypeRegistry(vault.assetTypesDir);
    return {
      vault,
      store,
      deps: {
        store,
        registry,
        assetTypes,
      },
    };
  }

  it('given proposals mode when organize then writes audit and does not call knowledge build', async () => {
    const { vault, store, deps } = await depsFor(path.join(dir, 'vault-a'));
    const cfg = await vault.getConfig();
    cfg.defaultProject = 'demo-app';
    await vault.saveConfig(cfg);

    const knowledgeBefore = readdirSync(vault.knowledgeDir).length;
    const report = await runProjectOrganize(vault, deps, {
      mode: 'proposals',
      project: 'demo-app',
    });

    expect(report.effectiveMode).toBe('proposals');
    expect(report.auditPath).toBeTruthy();
    expect(runKnowledgeBuild).not.toHaveBeenCalled();
    expect(readdirSync(vault.knowledgeDir).length).toBe(knowledgeBefore);
    store.close();
  });

  it('given auto without organize.autoReview when organize then degrades to proposals', async () => {
    const { vault, store, deps } = await depsFor(path.join(dir, 'vault-b'));
    const cfg = await vault.getConfig();
    cfg.defaultProject = 'demo-app';
    cfg.organize.mode = 'auto';
    cfg.organize.autoReview = {
      enabled: false,
      rubric: '',
      minConfidence: 0.7,
      requireQualityGate: true,
      allowRuleFallback: false,
      llmReview: true,
      promoteTo: 'reviewed',
    };
    await vault.saveConfig(cfg);

    const report = await runProjectOrganize(vault, deps, { mode: 'auto' });

    expect(report.effectiveMode).toBe('proposals');
    expect(report.degradedFromAuto).toBe(true);
    expect(runKnowledgeBuild).not.toHaveBeenCalled();
    store.close();
  });
});