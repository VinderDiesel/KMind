/**
 * Character-hash embedding. Must stay aligned with core `hashEmbed`
 * so pair features do not drift from the index embedder.
 */
export function hashEmbed(text, dimension = 384) {
    const vec = new Float32Array(dimension);
    const normalized = text.toLowerCase();
    for (let i = 0; i < normalized.length; i++) {
        const code = normalized.charCodeAt(i);
        const idx = code % dimension;
        vec[idx] = (vec[idx] ?? 0) + 1;
        const mix = (idx * 31 + code) % dimension;
        vec[mix] = (vec[mix] ?? 0) + 0.5;
    }
    let norm = 0;
    for (let i = 0; i < dimension; i++)
        norm += (vec[i] ?? 0) ** 2;
    norm = Math.sqrt(norm) || 1;
    for (let i = 0; i < dimension; i++) {
        vec[i] = (vec[i] ?? 0) / norm;
    }
    return vec;
}
/**
 * Cosine similarity of two equal-length vectors. Returns 0 when either is empty.
 */
export function cosine(a, b) {
    const n = Math.min(a.length, b.length);
    let dot = 0;
    let na = 0;
    let nb = 0;
    for (let i = 0; i < n; i++) {
        const av = a[i] ?? 0;
        const bv = b[i] ?? 0;
        dot += av * bv;
        na += av * av;
        nb += bv * bv;
    }
    const denom = Math.sqrt(na) * Math.sqrt(nb);
    return denom === 0 ? 0 : dot / denom;
}
