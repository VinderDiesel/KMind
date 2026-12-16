import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { KnowledgeAsset } from '@kmind/shared';
import { loadOntology } from './ontology-loader.js';
import { OntologyRegistry } from './ontology-registry.js';
import { syncBuiltinOntology } from './sync-builtin-classes.js';
import { checkOntologyDrift } from '../health/rules/ontology-drift.js';

const LEGACY_ONTOLOGY = `version: "1.0"
classes:
  KnowledgeAsset:
    abstract: true
    properties:
      id: { type: string, required: true }
      type: { type: enum, required: true, values: [problem, outcome, best_practice] }
      title: { type: string, required: true }
  BestPractice:
    parent: KnowledgeAsset
    properties:
      decision: { type: text, required: true }
relations:
  related_to: { from: KnowledgeAsset, to: KnowledgeAsset, symmetric: true }
`;

async function makeLegacyVault(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-ontology-sync-'));
  await fs.writeFile(
    path.join(dir, 'ontology.yaml'),
    LEGACY_ONTOLOGY,
    'utf8',
  );
  return dir;
}

function conceptAsset(): KnowledgeAsset {
  const now = new Date().toISOString();
  return {
    id: 'k-2026-12-15-001-abcd',
    type: 'concept',
    title: '订单完成语义',
    project: 'demo',
    timestamp: now,
    status: 'draft',
    confidence: 0.8,
    expiresAt: null,
    source: { terminal: 'manual', rawPath: 'raw/manual/x.md', capturedAt: now },
    context: {
      problem: 'p',
      alternatives: [],
      decision: 'd',
      rationale: 'r',
      tradeOffs: [],
    },
    tags: [],
    related: [],
    links: [],
    body: 'body',
    ontologyClass: 'Concept',
    metadata: {},
  };
}

describe('syncBuiltinOntology', () => {
  it('given legacy ontology without Concept when synced then adds class + type value and clears drift', async () => {
    const dir = await makeLegacyVault();
    const res = await syncBuiltinOntology(dir);
    expect(res.updated).toBe(true);
    expect(res.added).toContain('Concept');
    expect(res.addedTypeValues).toContain('concept');

    const synced = await loadOntology(dir);
    const registry = new OntologyRegistry();
    registry.load(synced);
    expect(registry.getClass('Concept')).not.toBeNull();
    expect(checkOntologyDrift([conceptAsset()], registry)).toEqual([]);
  });

  it('given already synced ontology when synced again then idempotent (no rewrite)', async () => {
    const dir = await makeLegacyVault();
    await syncBuiltinOntology(dir);
    const first = await fs.readFile(path.join(dir, 'ontology.yaml'), 'utf8');

    const second = await syncBuiltinOntology(dir);
    expect(second.updated).toBe(false);
    expect(second.added).toEqual([]);
    expect(second.addedTypeValues).toEqual([]);

    const again = await fs.readFile(path.join(dir, 'ontology.yaml'), 'utf8');
    expect(again).toBe(first);
  });

  it('given legacy ontology without Incident when synced then adds Incident class + enum and is idempotent', async () => {
    const dir = await makeLegacyVault();
    const res = await syncBuiltinOntology(dir);
    expect(res.added).toContain('Incident');
    expect(res.addedTypeValues).toContain('incident');

    const synced = await loadOntology(dir);
    expect(synced.classes.Incident).toBeDefined();
    expect(synced.classes.Incident?.parent).toBe('KnowledgeAsset');
    expect(
      synced.classes.KnowledgeAsset?.properties?.type?.values,
    ).toContain('incident');
    const registry = new OntologyRegistry();
    registry.load(synced);
    expect(registry.getClass('Incident')).not.toBeNull();

    const second = await syncBuiltinOntology(dir);
    expect(second.updated).toBe(false);
    expect(second.added).toEqual([]);
    expect(second.addedTypeValues).toEqual([]);
  });

  it('given user-defined class when synced then user class is preserved', async () => {
    const dir = await makeLegacyVault();
    const withUserClass = `${LEGACY_ONTOLOGY.replace(
      'classes:\n',
      'classes:\n  Runbook:\n    parent: KnowledgeAsset\n    properties:\n      decision: { type: text, required: true }\n',
    )}`;
    await fs.writeFile(
      path.join(dir, 'ontology.yaml'),
      withUserClass,
      'utf8',
    );
    await syncBuiltinOntology(dir);
    const synced = await loadOntology(dir);
    expect(synced.classes.Runbook).toBeDefined();
    expect(synced.classes.Concept).toBeDefined();
  });
});
