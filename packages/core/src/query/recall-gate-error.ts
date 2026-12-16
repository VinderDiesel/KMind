import { KMindError } from '@kmind/shared';

/**
 * Structured error when recall.gate=block rejects a capture.
 */
export function buildRecallGateError(
  project: string,
  windowHours: number,
): KMindError {
  return new KMindError(
    `recall_gate: 过去 ${windowHours}h 内 project=${project} 无 pack/search 召回 — 写知识前先 kmind_pack`,
    {
      category: 'RECALL_GATE',
      severity: 'medium',
      retryable: true,
      suggestion: `kmind_pack "<场景词>" --project ${project}`,
    },
  );
}