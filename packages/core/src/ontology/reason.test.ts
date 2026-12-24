import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { OntologySchema } from '@kmind/shared';
import { DEFAULT_ONTOLOGY } from './default-ontology.js';
import { checkEdge, classLineage, isA, transitiveClosure } from './reason.js';

const ontology = OntologySchema.parse(parseYaml(DEFAULT_ONTOLOGY));

describe('ontology reasoning', () => {
  it('given a builtin class when walking lineage then KnowledgeAsset is an ancestor', () => {
    expect(classLineage(ontology, 'Pitfall')).toEqual(['Pitfall', 'KnowledgeAsset']);
    expect(isA(ontology, 'Outcome', 'KnowledgeAsset')).toBe(true);
    expect(isA(ontology, 'Pitfall', 'Problem')).toBe(false);
  });

  it('given a verifies edge when the source is not an Outcome then domain check fails', () => {
    expect(checkEdge(ontology, 'verifies', 'Outcome', 'Problem').ok).toBe(true);
    expect(checkEdge(ontology, 'verifies', 'Pitfall', 'Problem').ok).toBe(false);
    expect(checkEdge(ontology, 'solves', 'Pitfall', 'Problem').ok).toBe(true);
  });

  it('given a supersedes chain when closing transitively then the head reaches the tail', () => {
    const closed = transitiveClosure(ontology, 'supersedes', [
      { fromId: 'a', toId: 'b', relationType: 'supersedes' },
      { fromId: 'b', toId: 'c', relationType: 'supersedes' },
    ]);
    expect(closed).toEqual(
      expect.arrayContaining([
        { fromId: 'a', toId: 'b' },
        { fromId: 'b', toId: 'c' },
        { fromId: 'a', toId: 'c' },
      ]),
    );
  });
});
