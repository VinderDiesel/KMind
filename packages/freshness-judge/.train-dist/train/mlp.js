import { FEATURE_DIM } from '../src/features.js';
import { JUDGE_LABELS, WeightsSchema } from '../src/schema.js';
/** Seeded uniform number in [0, 1). */
export function mulberry32(seed) {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
/**
 * He-initialize a ReLU MLP. Biases on the hidden layer start slightly positive.
 */
export function initMlp(hiddenDim, rng) {
    const inputDim = FEATURE_DIM;
    const scale1 = Math.sqrt(2 / inputDim);
    const scale2 = Math.sqrt(2 / hiddenDim);
    return {
        inputDim,
        hiddenDim,
        w1: fillGaussian(hiddenDim * inputDim, scale1, rng),
        b1: new Array(hiddenDim).fill(0.01),
        w2: fillGaussian(3 * hiddenDim, scale2, rng),
        b2: new Array(3).fill(0),
    };
}
/**
 * Softmax probabilities from this file's forward. Must stay aligned with `infer.forward`.
 */
export function forwardProbs(params, input) {
    return forwardCache(params, input).probs;
}
/**
 * Mean cross-entropy and its gradient for one full batch.
 */
export function batchGrad(params, batch) {
    const grad = zeroParams(params);
    if (batch.length === 0)
        return { loss: 0, grad };
    let loss = 0;
    const n = batch.length;
    for (const sample of batch) {
        const cache = forwardCache(params, sample.x);
        const prob = Math.max(cache.probs[sample.y] ?? 0, 1e-12);
        loss += -Math.log(prob);
        const dLogit = cache.probs.slice();
        dLogit[sample.y] = (dLogit[sample.y] ?? 0) - 1;
        for (let c = 0; c < 3; c++) {
            const g = (dLogit[c] ?? 0) / n;
            grad.b2[c] = (grad.b2[c] ?? 0) + g;
            for (let h = 0; h < params.hiddenDim; h++) {
                const idx = c * params.hiddenDim + h;
                grad.w2[idx] = (grad.w2[idx] ?? 0) + g * (cache.hidden[h] ?? 0);
            }
        }
        for (let h = 0; h < params.hiddenDim; h++) {
            if ((cache.pre[h] ?? 0) <= 0)
                continue;
            let dh = 0;
            for (let c = 0; c < 3; c++) {
                dh += ((dLogit[c] ?? 0) / n) * (params.w2[c * params.hiddenDim + h] ?? 0);
            }
            grad.b1[h] = (grad.b1[h] ?? 0) + dh;
            for (let i = 0; i < params.inputDim; i++) {
                const idx = h * params.inputDim + i;
                grad.w1[idx] = (grad.w1[idx] ?? 0) + dh * (sample.x[i] ?? 0);
            }
        }
    }
    return { loss: loss / n, grad };
}
/**
 * Scale the gradient so its L2 norm does not exceed `clip`.
 */
export function clipGrad(grad, clip) {
    const arrays = [grad.w1, grad.b1, grad.w2, grad.b2];
    let sum = 0;
    for (const arr of arrays) {
        for (const value of arr)
            sum += value * value;
    }
    const norm = Math.sqrt(sum);
    if (!Number.isFinite(norm) || norm <= clip || norm === 0)
        return;
    const scale = clip / norm;
    for (const arr of arrays) {
        for (let i = 0; i < arr.length; i++)
            arr[i] = (arr[i] ?? 0) * scale;
    }
}
/**
 * Create zero moments for `params`.
 */
export function initAdam(params) {
    return { m: zeroParams(params), v: zeroParams(params), t: 0 };
}
/**
 * One Adam update. `grad` is clipped in place when its norm exceeds `clip`.
 */
export function adamStep(params, grad, state, lr, clip) {
    clipGrad(grad, clip);
    state.t += 1;
    const b1 = 0.9;
    const b2 = 0.999;
    const eps = 1e-8;
    const c1 = 1 - b1 ** state.t;
    const c2 = 1 - b2 ** state.t;
    applyAdam(params.w1, grad.w1, state.m.w1, state.v.w1, lr, b1, b2, eps, c1, c2);
    applyAdam(params.b1, grad.b1, state.m.b1, state.v.b1, lr, b1, b2, eps, c1, c2);
    applyAdam(params.w2, grad.w2, state.m.w2, state.v.w2, lr, b1, b2, eps, c1, c2);
    applyAdam(params.b2, grad.b2, state.m.b2, state.v.b2, lr, b1, b2, eps, c1, c2);
}
/**
 * Validate params against the on-disk weight contract.
 */
export function toJudgeWeights(params) {
    return WeightsSchema.parse({
        version: 1,
        inputDim: params.inputDim,
        hiddenDim: params.hiddenDim,
        labels: [...JUDGE_LABELS],
        w1: params.w1,
        b1: params.b1,
        w2: params.w2,
        b2: params.b2,
    });
}
function forwardCache(params, input) {
    const { inputDim, hiddenDim, w1, b1, w2, b2 } = params;
    const pre = new Array(hiddenDim).fill(0);
    const hidden = new Array(hiddenDim).fill(0);
    for (let h = 0; h < hiddenDim; h++) {
        let sum = b1[h] ?? 0;
        for (let i = 0; i < inputDim; i++) {
            sum += (w1[h * inputDim + i] ?? 0) * (input[i] ?? 0);
        }
        pre[h] = sum;
        hidden[h] = sum > 0 ? sum : 0;
    }
    const logits = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
        let sum = b2[c] ?? 0;
        for (let h = 0; h < hiddenDim; h++) {
            sum += (w2[c * hiddenDim + h] ?? 0) * (hidden[h] ?? 0);
        }
        logits[c] = sum;
    }
    return { probs: softmax(logits), pre, hidden };
}
function softmax(logits) {
    const max = Math.max(...logits);
    const exps = logits.map((v) => Math.exp(v - max));
    const sum = exps.reduce((acc, v) => acc + v, 0) || 1;
    return exps.map((v) => v / sum);
}
function zeroParams(params) {
    return {
        inputDim: params.inputDim,
        hiddenDim: params.hiddenDim,
        w1: new Array(params.w1.length).fill(0),
        b1: new Array(params.b1.length).fill(0),
        w2: new Array(params.w2.length).fill(0),
        b2: new Array(params.b2.length).fill(0),
    };
}
function fillGaussian(length, scale, rng) {
    const out = new Array(length);
    for (let i = 0; i < length; i++)
        out[i] = gaussian(rng) * scale;
    return out;
}
function gaussian(rng) {
    let u = 0;
    let v = 0;
    while (u === 0)
        u = rng();
    while (v === 0)
        v = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
function applyAdam(param, grad, m, v, lr, b1, b2, eps, c1, c2) {
    for (let i = 0; i < param.length; i++) {
        const g = grad[i] ?? 0;
        m[i] = b1 * (m[i] ?? 0) + (1 - b1) * g;
        v[i] = b2 * (v[i] ?? 0) + (1 - b2) * g * g;
        const mHat = (m[i] ?? 0) / c1;
        const vHat = (v[i] ?? 0) / c2;
        param[i] = (param[i] ?? 0) - (lr * mHat) / (Math.sqrt(vHat) + eps);
    }
}
