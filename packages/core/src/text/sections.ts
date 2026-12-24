import { createHash } from 'node:crypto';

export interface BodySection {
  idx: number;
  heading: string;
  text: string;
}

const MAX_SECTION_CHARS = 2000;
const MIN_SECTION_CHARS = 6;

/**
 * Split a Markdown body at `## ` headings. Text before the first heading is
 * section 0 (heading ''). Tiny sections are dropped; long ones are capped.
 */
export function splitSections(body: string): BodySection[] {
  const lines = (body ?? '').split('\n');
  const raw: Array<{ heading: string; lines: string[] }> = [{ heading: '', lines: [] }];
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    const m = !inFence ? /^##\s+(.+?)\s*$/.exec(line) : null;
    if (m) {
      raw.push({ heading: m[1]!.replace(/^#+\s*/, '').trim(), lines: [] });
      continue;
    }
    raw[raw.length - 1]!.lines.push(line);
  }
  const out: BodySection[] = [];
  for (const s of raw) {
    const text = s.lines.join('\n').trim();
    if (text.length < MIN_SECTION_CHARS) continue;
    out.push({
      idx: out.length,
      heading: s.heading,
      text: text.length > MAX_SECTION_CHARS ? text.slice(0, MAX_SECTION_CHARS) : text,
    });
  }
  return out;
}

/** Text embedded for the whole card (title + scenario + body, capped). */
export function assetEmbeddingText(asset: {
  title: string;
  body: string;
  metadata?: Record<string, unknown>;
}): string {
  const scenario =
    typeof asset.metadata?.scenario === 'string' ? asset.metadata.scenario : '';
  const text = `${asset.title}\n${scenario}\n${asset.body}`;
  return text.length > 8000 ? text.slice(0, 8000) : text;
}

/** Text embedded for one section chunk. */
export function chunkEmbeddingText(title: string, section: BodySection): string {
  return `${title}${section.heading ? ` / ${section.heading}` : ''}\n${section.text}`;
}

/** Stable short content hash used to reuse vectors across reindex. */
export function contentHash(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 32);
}
