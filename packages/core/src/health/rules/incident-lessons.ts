import type { KnowledgeAsset } from '@kmind/shared';
import type { DependencyRelationRow } from '../../lifecycle/dependents.js';
import type { HealthIssue } from './expiry.js';

/**
 * Medium-severity lint: an incident (event/postmortem) card should be linked
 * from at least one reusable lesson via derives_from (lesson → incident).
 * Diagnosis only; never auto-captures or rewrites assets.
 */
export function checkIncidentLessons(
  assets: KnowledgeAsset[],
  relations: DependencyRelationRow[],
): HealthIssue[] {
  const issues: HealthIssue[] = [];
  for (const incident of assets) {
    if (incident.type !== 'incident') continue;
    if (incident.status === 'deprecated') continue;
    const hasLesson = relations.some(
      (r) =>
        r.toId === incident.id &&
        r.relationType === 'derives_from' &&
        r.fromId !== incident.id,
    );
    if (hasLesson) continue;
    const project = incident.project?.trim();
    const projectArg = project && project !== 'global' ? project : '<project>';
    issues.push({
      rule: 'incident_without_lesson',
      severity: 'medium',
      assetId: incident.id,
      message: `事件 ${incident.id}「${incident.title}」尚未沉淀可复用经验（无 derives_from 经验卡）`,
      nextAction: `kmind capture --type pitfall --project ${projectArg} --incident ${incident.id} ...`,
    });
  }
  return issues;
}
