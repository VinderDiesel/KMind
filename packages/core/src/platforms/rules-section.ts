/**
 * Marked KMind protocol section inside agent rule files (AGENTS.md / CLAUDE.md).
 * The markers make injection idempotent and precisely reversible on uninstall.
 */

export const KMIND_SECTION_START = '<!-- kmind:agent-protocol:start -->';
export const KMIND_SECTION_END = '<!-- kmind:agent-protocol:end -->';

/** Ledger marker: this recorded "key" is a rule section, not an MCP config key. */
export const RULES_SECTION_LEDGER_KEY = `section:kmind:agent-protocol`;

/**
 * Upsert the marked KMind protocol block into existing markdown.
 * Preserves all content outside the markers.
 */
export function upsertKmindSection(
  existing: string,
  sectionBody: string,
): { next: string; action: 'section_appended' | 'section_updated' | 'section_unchanged' } {
  const section = normalizeSection(sectionBody);
  const start = existing.indexOf(KMIND_SECTION_START);
  const end = existing.indexOf(KMIND_SECTION_END);

  if (start !== -1 && end !== -1 && end > start) {
    const before = existing.slice(0, start);
    const after = existing.slice(end + KMIND_SECTION_END.length);
    const next = `${before}${section}${trimLeadingNewlines(after)}`;
    if (collapseWs(next) === collapseWs(existing)) {
      return { next: existing, action: 'section_unchanged' };
    }
    return { next: ensureTrailingNewline(next), action: 'section_updated' };
  }

  const base = existing.replace(/\s*$/, '');
  const next =
    base.length === 0
      ? ensureTrailingNewline(section)
      : `${base}\n\n${ensureTrailingNewline(section)}`;
  return { next, action: 'section_appended' };
}

/**
 * Remove the marked KMind section (markers included) from markdown.
 * Everything outside the markers survives byte-for-byte.
 */
export function stripKmindSection(existing: string): {
  next: string;
  removed: boolean;
} {
  const start = existing.indexOf(KMIND_SECTION_START);
  const end = existing.indexOf(KMIND_SECTION_END);
  if (start === -1 || end === -1 || end < start) {
    return { next: existing, removed: false };
  }
  const before = existing.slice(0, start).replace(/\s*$/, '');
  const after = existing
    .slice(end + KMIND_SECTION_END.length)
    .replace(/^\s*\n/, '');
  const next =
    before.length === 0
      ? after
      : after.length === 0
        ? ensureTrailingNewline(before)
        : `${before}\n\n${after}`;
  return { next, removed: true };
}

function normalizeSection(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.startsWith(KMIND_SECTION_START) &&
    trimmed.endsWith(KMIND_SECTION_END)
  ) {
    return ensureTrailingNewline(trimmed);
  }
  return ensureTrailingNewline(
    `${KMIND_SECTION_START}\n${trimmed}\n${KMIND_SECTION_END}`,
  );
}

function ensureTrailingNewline(s: string): string {
  return s.endsWith('\n') ? s : `${s}\n`;
}

function trimLeadingNewlines(s: string): string {
  return s.replace(/^\n*/, '\n');
}

function collapseWs(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}
