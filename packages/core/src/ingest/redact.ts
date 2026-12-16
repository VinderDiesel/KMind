/**
 * Secret redaction for ingested session transcripts.
 * Scans raw text before it lands in `raw/sessions/` and replaces secret
 * patterns with `<redacted:<type>>` markers, counting hits per type.
 * Redaction is applied per line (Authorization headers, etc.) and inline.
 */

export type RedactionType =
  | 'api-key'
  | 'github-token'
  | 'aws-access-key'
  | 'jwt'
  | 'authorization';

export type RedactionCounts = Partial<Record<RedactionType, number>>;

export interface RedactResult {
  text: string;
  counts: RedactionCounts;
}

const MARKERS: Array<{ type: RedactionType; pattern: RegExp }> = [
  // sk-* OpenAI-style keys: sk- followed by 12+ word chars
  { type: 'api-key', pattern: /sk-[A-Za-z0-9_-]{12,}/g },
  // GitHub fine-grained PATs / classic tokens
  { type: 'github-token', pattern: /ghp_[A-Za-z0-9]{20,}/g },
  { type: 'github-token', pattern: /gho_[A-Za-z0-9]{20,}/g },
  { type: 'github-token', pattern: /github_pat_[A-Za-z0-9_]{20,}/g },
  // AWS access key id
  { type: 'aws-access-key', pattern: /AKIA[0-9A-Z]{16}/g },
  // JWT compact serialization: three dot-separated base64url segments
  {
    type: 'jwt',
    pattern:
      /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  },
  // Authorization header values
  {
    type: 'authorization',
    pattern:
      /(Authorization\s*:\s*)(?:Bearer\s+|Basic\s+|Token\s+)?[A-Za-z0-9._~+/=-]+/gi,
  },
];

/**
 * Replace secret patterns in `input` with `<redacted:<type>>` markers.
 * Returns the redacted text plus a per-type hit count.
 */
export function redactSecrets(input: string): RedactResult {
  let text = input;
  const counts: RedactionCounts = {};
  for (const { type, pattern } of MARKERS) {
    let hits = 0;
    text = text.replace(pattern, (match) => {
      if (type === 'authorization' && !/Authorization\s*:/i.test(match)) {
        return match; // pattern prefix matched something that is not a header
      }
      hits += 1;
      return `<redacted:${type}>`;
    });
    if (hits > 0) counts[type] = (counts[type] ?? 0) + hits;
  }
  return { text, counts };
}

/**
 * Human-readable summary of redaction counts ('' when nothing redacted).
 */
export function summarizeRedactions(counts: RedactionCounts): string {
  const entries = Object.entries(counts) as Array<
    [RedactionType, number | undefined]
  >;
  return entries
    .filter(([, n]) => (n ?? 0) > 0)
    .map(([type, n]) => `${type}:${n}`)
    .join(', ');
}
