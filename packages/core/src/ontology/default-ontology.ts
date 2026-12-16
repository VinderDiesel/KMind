/**
 * Builtin vault ontology template (ADR-001 short-term: one class per type).
 * New vaults write this verbatim; existing vaults are topped up by
 * `syncBuiltinOntology` so adding a builtin type never produces ontology-drift.
 */
export const DEFAULT_ONTOLOGY = `version: "1.0"
classes:
  KnowledgeAsset:
    abstract: true
    description: Base knowledge asset
    properties:
      id: { type: string, required: true }
      type: { type: enum, required: true, values: [problem, outcome, problem_solution, best_practice, architecture_design, tool_usage, pitfall, code_snippet, process_spec, concept, incident] }
      title: { type: string, required: true }
  Problem:
    parent: KnowledgeAsset
    description: Open issue / symptom to track; resolution via solves + verifies edges
    properties:
      decision: { type: text, required: false }
  Outcome:
    parent: KnowledgeAsset
    description: Implementation / verification result of a solution
    properties:
      decision: { type: text, required: true }
  ProblemSolution:
    parent: KnowledgeAsset
    properties:
      decision: { type: text, required: true }
  BestPractice:
    parent: KnowledgeAsset
    properties:
      decision: { type: text, required: true }
  ArchitectureDesign:
    parent: KnowledgeAsset
    properties:
      decision: { type: text, required: true }
  ToolUsage:
    parent: KnowledgeAsset
    properties:
      decision: { type: text, required: true }
  Pitfall:
    parent: KnowledgeAsset
    properties:
      decision: { type: text, required: true }
  CodeSnippet:
    parent: KnowledgeAsset
    properties:
      decision: { type: text, required: true }
  ProcessSpec:
    parent: KnowledgeAsset
    properties:
      decision: { type: text, required: true }
  Concept:
    parent: KnowledgeAsset
    description: Project concept / field semantics / state scope (semantic layer)
    properties:
      decision: { type: text, required: true }
  Incident:
    parent: KnowledgeAsset
    description: One-off incident / outage / postmortem; reusable lessons link via derives_from
    properties:
      decision: { type: text, required: true }
  Entity:
    properties:
      name: { type: string, required: true }
relations:
  derives_from: { from: KnowledgeAsset, to: KnowledgeAsset, description: Derived from prior knowledge }
  supersedes: { from: KnowledgeAsset, to: KnowledgeAsset, description: Replaces older asset }
  contradicts: { from: KnowledgeAsset, to: KnowledgeAsset, description: Conflicts with }
  related_to: { from: KnowledgeAsset, to: KnowledgeAsset, symmetric: true, description: Soft association }
  mentions: { from: KnowledgeAsset, to: Entity }
  solves: { from: KnowledgeAsset, to: Problem, description: Solution addresses a Problem }
  verifies: { from: Outcome, to: Problem, description: Outcome confirms problem resolution state }
  results_in: { from: KnowledgeAsset, to: Outcome, description: Solution produced this Outcome }
  part_of: { from: KnowledgeAsset, to: KnowledgeAsset, description: Detail card belongs to overview hub }
`;
