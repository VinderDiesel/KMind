import { cosine, hashEmbed } from './hash-embed.js';
/** Fixed feature order. Changing this bumps manifest `featureVersion`. */
export const PAIR_FEATURE_NAMES = [
    'titleEqual',
    'titleJaccard',
    'bodyJaccard',
    'hashCosine',
    'conflictKeyword',
    'sameProject',
    'sameType',
    'timeDelta',
    'lengthRatio',
];
/** Width of `buildPairFeatures`. */
export const FEATURE_DIM = PAIR_FEATURE_NAMES.length;
const CONFLICT_RE = /改成|不再|废弃|已迁移|deprecated|replaced|no longer|migrated/i;
/**
 * Whether text contains a fixed conflict cue. The pattern is not user input.
 */
export function hasConflictKeyword(text) {
    return CONFLICT_RE.test(text);
}
/**
 * Tokenize ASCII words and CJK characters for Jaccard overlap.
 */
export function tokenize(text) {
    const lower = text.toLowerCase();
    const ascii = lower.match(/[a-z0-9]+/g) ?? [];
    const cjk = [];
    for (const ch of lower) {
        if (/[\u4e00-\u9fff]/.test(ch))
            cjk.push(ch);
    }
    return [...ascii, ...cjk];
}
/**
 * Jaccard overlap of two titles in [0, 1].
 */
export function titleSimilarity(a, b) {
    return jaccard(tokenize(a), tokenize(b));
}
function jaccard(a, b) {
    if (a.length === 0 || b.length === 0)
        return 0;
    const sb = new Set(b);
    const sa = new Set(a);
    let inter = 0;
    for (const token of sa) {
        if (sb.has(token))
            inter += 1;
    }
    const union = sa.size + sb.size - inter;
    return union === 0 ? 0 : inter / union;
}
/**
 * Build the fixed pair feature vector used by both inference and future training.
 */
export function buildPairFeatures(pair) {
    const newTitle = pair.newTitle.trim();
    const oldTitle = pair.candidateTitle.trim();
    const newBody = pair.newBody.slice(0, 500);
    const oldBody = pair.candidateBody.slice(0, 500);
    const titleEqual = newTitle.replace(/\s+/g, '').toLowerCase() ===
        oldTitle.replace(/\s+/g, '').toLowerCase()
        ? 1
        : 0;
    const hashCos = cosine(hashEmbed(`${newTitle}\n${newBody}`), hashEmbed(`${oldTitle}\n${oldBody}`));
    return [
        titleEqual,
        titleSimilarity(newTitle, oldTitle),
        jaccard(tokenize(newBody), tokenize(oldBody)),
        clamp01(hashCos),
        hasConflictKeyword(`${newTitle}\n${newBody}`) ? 1 : 0,
        pair.newProject.trim() === pair.candidateProject.trim() ? 1 : 0,
        pair.newType && pair.newType === pair.candidateType ? 1 : 0,
        timeDelta01(pair.newTimestamp, pair.candidateTimestamp),
        lengthRatio(newBody, oldBody),
    ];
}
function clamp01(n) {
    if (!Number.isFinite(n))
        return 0;
    return Math.min(1, Math.max(0, n));
}
function timeDelta01(a, b) {
    if (!a || !b)
        return 0;
    const da = Date.parse(a);
    const db = Date.parse(b);
    if (!Number.isFinite(da) || !Number.isFinite(db))
        return 0;
    const days = Math.abs(da - db) / 86_400_000;
    return Math.min(1, days / 365);
}
function lengthRatio(a, b) {
    const la = Math.max(1, a.length);
    const lb = Math.max(1, b.length);
    return Math.min(la, lb) / Math.max(la, lb);
}
