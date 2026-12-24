const CJK_RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;
const LATIN_TOKEN = /[\p{L}\p{N}_$][\p{L}\p{N}_$.\-/#]*/gu;

let wordSegmenter: Intl.Segmenter | null | undefined;

function getSegmenter(): Intl.Segmenter | null {
  if (wordSegmenter !== undefined) return wordSegmenter;
  try {
    wordSegmenter = new Intl.Segmenter('zh', { granularity: 'word' });
  } catch {
    wordSegmenter = null;
  }
  return wordSegmenter;
}

/** Dictionary words of one CJK run (ICU); empty when Intl.Segmenter is unavailable. */
function cjkWords(run: string): string[] {
  const seg = getSegmenter();
  if (!seg) return [];
  const out: string[] = [];
  for (const part of seg.segment(run)) {
    if (part.isWordLike && part.segment.trim()) out.push(part.segment);
  }
  return out;
}

function cjkBigrams(run: string): string[] {
  const chars = [...run];
  const out: string[] = [];
  for (let i = 0; i + 1 < chars.length; i++) out.push(chars[i]! + chars[i + 1]!);
  return out;
}

/**
 * Split identifiers into sub-words: `buildContextPack` → build context pack,
 * `snake_case_name` → snake case name, `a/b.ts` → a b ts.
 */
export function identifierParts(token: string): string[] {
  const pieces = token
    .split(/[_\-./#$]+/)
    .flatMap((p) => p.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/))
    .map((p) => p.toLowerCase())
    .filter((p) => p.length >= 2);
  return pieces.length > 1 ? pieces : [];
}

export interface SegmentOptions {
  /** Emit single CJK chars (index side) so one-char queries still match. */
  unigrams?: boolean;
  /** Emit identifier sub-words (camelCase / snake_case / path parts). */
  identifiers?: boolean;
}

/**
 * Tokenize mixed CJK / Latin text for FTS and lexical features.
 * CJK runs → ICU words + overlapping bigrams (+ unigrams when asked);
 * Latin runs → lowercase words (+ identifier sub-words).
 */
export function segmentText(text: string, opts: SegmentOptions = {}): string[] {
  const tokens: string[] = [];
  const source = text ?? '';
  let last = 0;
  const pushLatin = (chunk: string): void => {
    for (const m of chunk.matchAll(LATIN_TOKEN)) {
      const raw = m[0].replace(/[.\-/#]+$/, '');
      if (!raw) continue;
      const lower = raw.toLowerCase();
      tokens.push(lower);
      if (opts.identifiers !== false) {
        for (const p of identifierParts(raw)) tokens.push(p);
      }
    }
  };
  for (const m of source.matchAll(CJK_RUN)) {
    const idx = m.index ?? 0;
    if (idx > last) pushLatin(source.slice(last, idx));
    const run = m[0];
    const chars = [...run];
    if (chars.length === 1) {
      tokens.push(run);
    } else {
      for (const w of cjkWords(run)) tokens.push(w);
      for (const b of cjkBigrams(run)) tokens.push(b);
      if (opts.unigrams) for (const c of chars) tokens.push(c);
    }
    last = idx + run.length;
  }
  if (last < source.length) pushLatin(source.slice(last));
  return tokens;
}

/** Space-joined token stream stored in FTS5 columns (unicode61 splits on spaces). */
export function toIndexText(text: string): string {
  return segmentText(text, { unigrams: true }).join(' ');
}

/** Unique query tokens (no unigrams unless the CJK run is a single char). */
export function queryTokens(query: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of segmentText(query, { unigrams: false })) {
    const clean = t.replace(/["'*^():]/g, '').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

/**
 * Function words and question fillers. Indexed documents contain them too, so
 * as OR terms they match nearly every card and bm25 lets them outweigh the
 * rare, meaningful term (「查看 coverage 是否完整的命令」 ranked the coverage card 15th).
 */
const QUERY_STOPWORDS: ReadonlySet<string> = new Set([
  '的', '了', '是', '在', '和', '与', '或', '及', '也', '都', '就', '把', '被', '对', '从', '到',
  '为', '以', '其', '这', '那', '有', '没', '不', '很', '更', '最', '会', '能', '要', '等', '之',
  '吗', '呢', '吧', '啊', '个', '一', '上', '下', '中', '里', '后', '前', '时', '并', '而', '但',
  '是否', '怎么', '如何', '什么', '为什么', '哪个', '哪些', '可以', '需要', '应该', '进行', '一下',
  '一个', '一张', '这个', '那个', '时候', '如果', '因为', '所以', '但是', '然后', '以及', '或者',
  'the', 'a', 'an', 'of', 'to', 'in', 'on', 'for', 'and', 'or', 'is', 'are', 'be',
  'how', 'what', 'why', 'when', 'do', 'does', 'can', 'with', 'by', 'at', 'it',
]);

function isCjk(token: string): boolean {
  return /^[\p{Script=Han}]+$/u.test(token);
}

/**
 * Query tokens worth matching: stopwords dropped, and a CJK bigram dropped
 * when a dictionary word already covers it (「完整」 keeps, 「否完」 goes).
 * Falls back to the raw tokens when filtering removes everything.
 */
export function contentTokens(query: string): string[] {
  const raw = queryTokens(query);
  const words = new Set<string>();
  for (const run of query.match(CJK_RUN) ?? []) {
    for (const w of cjkWords(run)) if (!QUERY_STOPWORDS.has(w)) words.add(w);
  }
  const kept = raw.filter((t) => {
    if (QUERY_STOPWORDS.has(t)) return false;
    if (isCjk(t) && [...t].length === 2 && !words.has(t)) {
      // A bigram the segmenter did not accept as a word only adds noise once
      // dictionary words are matched (「否完」 across 是否|完整).
      if ([...words].some((w) => w.includes(t[0]!) || w.includes(t[1]!))) return false;
    }
    if (isCjk(t) && [...t].length === 1) {
      if ([...words].some((w) => w.includes(t))) return false;
    }
    return true;
  });
  return kept.length > 0 ? kept : raw;
}

/**
 * Build a safe FTS5 MATCH expression (quoted OR terms). Returns '' when the
 * query has no searchable token.
 */
export function buildFtsMatch(query: string, extraTerms: string[] = []): string {
  const tokens = contentTokens(query);
  for (const extra of extraTerms) {
    for (const t of contentTokens(extra)) if (!tokens.includes(t)) tokens.push(t);
  }
  return tokens
    .slice(0, 64)
    .map((t) => `"${t.replace(/"/g, '""')}"`)
    .join(' OR ');
}
