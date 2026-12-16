import { ApplicabilitySchema, type Applicability } from '@kmind/shared';

function splitList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return [
      ...new Set(
        raw
          .filter((x): x is string => typeof x === 'string')
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    ];
  }
  if (typeof raw !== 'string') return [];
  return [
    ...new Set(
      raw
        .split(/[,;\n]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}

export interface ApplicabilityInput {
  /** Full applicability JSON string or object (condition/paths/versions/...). */
  applicability?: unknown;
  /** CLI/MCP shorthand: comma-separated paths. */
  appliesTo?: unknown;
  /** CLI/MCP shorthand: comma-separated versions. */
  versionRange?: unknown;
  /** CLI/MCP shorthand: comma-separated excluded scopes. */
  excluded?: unknown;
  /** CLI/MCP shorthand: free-form condition. */
  condition?: unknown;
}

/**
 * Normalize raw capture options into structured applicability.
 * Invalid inputs are dropped (soft gate: never block a capture on this).
 */
export function normalizeApplicability(
  input: ApplicabilityInput,
): Applicability | undefined {
  let base: Record<string, unknown> = {};
  if (typeof input.applicability === 'string' && input.applicability.trim()) {
    try {
      const parsed = JSON.parse(input.applicability) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        base = { ...(parsed as Record<string, unknown>) };
      }
    } catch {
      /* malformed JSON falls back to shorthand flags */
    }
  } else if (
    input.applicability &&
    typeof input.applicability === 'object' &&
    !Array.isArray(input.applicability)
  ) {
    base = { ...(input.applicability as Record<string, unknown>) };
  }
  if (typeof input.condition === 'string' && input.condition.trim()) {
    base.condition = input.condition.trim();
  }
  const paths = splitList(input.appliesTo);
  if (paths.length) base.paths = paths;
  const versions = splitList(input.versionRange);
  if (versions.length) base.versions = versions;
  const excluded = splitList(input.excluded);
  if (excluded.length) base.excluded = excluded;
  if (Object.keys(base).length === 0) return undefined;
  const parsed = ApplicabilitySchema.safeParse(base);
  return parsed.success ? parsed.data : undefined;
}
