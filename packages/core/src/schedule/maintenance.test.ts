import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createVault } from '../storage/vault.js';
import { SqliteStore } from '../storage/sqlite-store.js';
import { OntologyRegistry } from '../ontology/ontology-registry.js';
import { loadOntology } from '../ontology/ontology-loader.js';
import { runPlatformMaintenance } from './maintenance.js';

function goodLines(count = 4): string[] {
  const roles = ['user', 'assistant'];
  return Array.from({ length: count }, (_, i) =>
    JSON.stringify({
      role: roles[i % 2],
      content: `msg ${i} from maintenance test`,
      timestamp: new Date(
        Date.parse('2026-10-20T00:00:00.000Z') + i * 1000,
      ).toISOString(),
    }),
  );
}

describe('runPlatformMaintenance', () => {
  let dir: string;
  let home: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-maint-'));
    home = path.join(dir, 'home');
    mkdirSync(path.join(home, '.cursor', 'projects', 'proj1'), {
      recursive: true,
    });
    writeFileSync(
      path.join(home, '.cursor', 'projects', 'proj1', 's1.jsonl'),
      `${goodLines().join('\n')}\n`,
    );
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('given cursor descriptor sessions when maintain then ingests raw and finishes lint+reindex', async () => {
    const vault = createVault(path.join(dir, 'vault'));
    await vault.init();
    const cfg = await vault.getConfig();
    cfg.capture.autoCapture = false;
    cfg.capture.compileSessions = false;
    await vault.saveConfig(cfg);

    const store = new SqliteStore(vault.indexPath);
    await store.migrate();
    const registry = new OntologyRegistry();
    registry.load(await loadOntology(vault.ontologyDir));

    const result = await runPlatformMaintenance(
      vault,
      { sqlite: store, registry, homedir: home },
      'cursor',
    );

    expect(result.platform).toBe('cursor');
    expect(result.captured).toBe(1);
    expect(result.reindex.assetCount).toBeGreaterThanOrEqual(0);
    expect(typeof result.lint.issueCount).toBe('number');
    expect(result.compile.processed).toBeGreaterThanOrEqual(0);

    // Raw landed under sessions/cursor/ and watermark recorded the pass.
    const rawFile = path.join(
      vault.rawDir,
      'sessions',
      'cursor',
      'proj1',
      's1.jsonl',
    );
    expect(readFileSync(rawFile, 'utf8')).toContain('msg 0');
    const state = JSON.parse(
      readFileSync(path.join(vault.auditDir, 'ingest-state.json'), 'utf8'),
    ) as { watermarks: Record<string, unknown> };
    expect(state.watermarks['cursor::proj1/s1']).toBeDefined();

    store.close();
  });

  it('given unknown platform when maintain then throws', async () => {
    const vault = createVault(path.join(dir, 'vault'));
    await vault.init();
    const store = new SqliteStore(vault.indexPath);
    await store.migrate();
    const registry = new OntologyRegistry();
    registry.load(await loadOntology(vault.ontologyDir));
    await expect(
      runPlatformMaintenance(
        vault,
        { sqlite: store, registry, homedir: home },
        'nope',
      ),
    ).rejects.toThrow(/Unknown platform/);
    store.close();
  });
});
