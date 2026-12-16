import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PERSONAL_EXPERIENCE_PROJECT } from '@kmind/shared';
import { createVault } from '../storage/vault.js';
import { SqliteStore } from '../storage/sqlite-store.js';
import { OntologyRegistry } from '../ontology/ontology-registry.js';
import { loadOntology } from '../ontology/ontology-loader.js';
import { createAssetTypeRegistry } from '../asset-types/registry.js';
import {
  discoverMineRepos,
  registerMineRepo,
  runExperienceMine,
} from './mine-run.js';

describe('mine-run', () => {
  let personalDir: string;
  let repoDir: string;

  beforeEach(() => {
    personalDir = mkdtempSync(path.join(tmpdir(), 'kmind-personal-'));
    repoDir = mkdtempSync(path.join(tmpdir(), 'kmind-repo-'));
  });

  afterEach(() => {
    rmSync(personalDir, { recursive: true, force: true });
    rmSync(repoDir, { recursive: true, force: true });
  });

  it('given registered repo when mine without llm then writes rule draft', async () => {
    // given
    git(repoDir, ['init', '-b', 'main']);
    git(repoDir, ['config', 'user.email', 't@t.com']);
    git(repoDir, ['config', 'user.name', 't']);
    mkdirSync(path.join(repoDir, 'src'));
    writeFileSync(path.join(repoDir, 'src', 'a.ts'), 'export const a = 1;\n');
    git(repoDir, ['add', '-A']);
    git(repoDir, ['commit', '-m', 'feat: add module a']);

    const vault = createVault(personalDir);
    await vault.init();
    const store = new SqliteStore(vault.indexPath);
    await store.migrate();
    const registry = new OntologyRegistry();
    registry.load(await loadOntology(vault.ontologyDir));
    const assetTypes = await createAssetTypeRegistry(vault.assetTypesDir);

    await registerMineRepo(vault, repoDir);
    const config = await vault.getConfig();
    config.experience.mine.llmPreferred = false;
    config.experience.mine.lookbackDays = 30;
    config.experience.mine.minConfidence = 0.4;
    await vault.saveConfig(config);

    // when
    const result = await runExperienceMine(
      vault,
      { store, registry, assetTypes },
      { includeWorkingTree: false },
    );

    // then
    expect(result.repos).toContain(path.resolve(repoDir));
    expect(result.draftsCreated).toBeGreaterThanOrEqual(1);
    expect(result.promoted).toBe(0);
    expect(result.llmFallback).toBe(true);

    const assets = await store.queryAssets({
      project: PERSONAL_EXPERIENCE_PROJECT,
      limit: 100,
    });
    expect(assets.some((a) => a.status === 'draft')).toBe(true);
    expect(assets.some((a) => a.status === 'reviewed')).toBe(false);
    expect(
      assets.some((a) => typeof a.metadata?.mineUnitId === 'string'),
    ).toBe(true);
  });

  it('given defined auto review when rule cards allowed then promotes to reviewed', async () => {
    git(repoDir, ['init', '-b', 'main']);
    git(repoDir, ['config', 'user.email', 't@t.com']);
    git(repoDir, ['config', 'user.name', 't']);
    mkdirSync(path.join(repoDir, 'src'));
    writeFileSync(path.join(repoDir, 'src', 'a.ts'), 'export const a = 1;\n');
    git(repoDir, ['add', '-A']);
    git(repoDir, ['commit', '-m', 'feat: add module a']);

    const vault = createVault(personalDir);
    await vault.init();
    const store = new SqliteStore(vault.indexPath);
    await store.migrate();
    const registry = new OntologyRegistry();
    registry.load(await loadOntology(vault.ontologyDir));
    const assetTypes = await createAssetTypeRegistry(vault.assetTypesDir);

    await registerMineRepo(vault, repoDir);
    const config = await vault.getConfig();
    config.experience.mine.llmPreferred = false;
    config.experience.mine.minConfidence = 0.4;
    config.experience.autoReview = {
      enabled: true,
      definedAt: new Date().toISOString(),
      rubric: '规则卡在测试中允许升知识',
      minConfidence: 0.5,
      requireQualityGate: false,
      allowRuleFallback: true,
      llmReview: false,
      promoteTo: 'reviewed',
    };
    await vault.saveConfig(config);

    const result = await runExperienceMine(
      vault,
      { store, registry, assetTypes },
      { includeWorkingTree: false },
    );

    expect(result.promoted).toBeGreaterThanOrEqual(1);
    expect(result.draftsCreated).toBe(0);
    const assets = await store.queryAssets({
      project: PERSONAL_EXPERIENCE_PROJECT,
      limit: 100,
    });
    expect(assets.some((a) => a.status === 'reviewed')).toBe(true);
  });

  it('given nested repo with project vault when discover then lists absolute path', async () => {
    const scanRoot = mkdtempSync(path.join(tmpdir(), 'kmind-scan-'));
    const nested = path.join(scanRoot, 'apps', 'svc');
    mkdirSync(nested, { recursive: true });
    git(nested, ['init', '-b', 'main']);
    const vaultDir = path.join(nested, '.kmind-knowledge');
    mkdirSync(vaultDir, { recursive: true });
    writeFileSync(path.join(vaultDir, 'config.yaml'), 'version: "0.1.0"\n', 'utf8');

    const found = await discoverMineRepos({ root: scanRoot, depth: 4 });
    expect(found).toContain(path.resolve(nested));

    rmSync(scanRoot, { recursive: true, force: true });
  });
});

function git(cwd: string, args: string[]): void {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) {
    throw new Error(`git ${args.join(' ')}: ${r.stderr || r.stdout}`);
  }
}
