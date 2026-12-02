import { buildPairFeatures, FEATURE_DIM, type PairText } from './features.js';
import {
  JUDGE_LABELS,
  type JudgeLabel,
  type JudgeWeights,
} from './schema.js';

/** Scored relation between a new statement and one candidate card. */
export interface JudgePrediction {
  label: JudgeLabel;
  confidence: number;
}

/** Loaded judge. Stateless and safe to call from multiple requests. */
export interface FreshnessJudge {
  score(pair: PairText): JudgePrediction;
}

/**
 * ReLU hidden layer and 3-way softmax. `input` length must match `weights.inputDim`.
 */
export function forward(weights: JudgeWeights, input: number[]): number[] {
  const { inputDim, hiddenDim, w1, b1, w2, b2 } = weights;
  const hidden = new Array<number>(hiddenDim).fill(0);
  for (let h = 0; h < hiddenDim; h++) {
    let sum = b1[h] ?? 0;
    for (let i = 0; i < inputDim; i++) {
      sum += (w1[h * inputDim + i] ?? 0) * (input[i] ?? 0);
    }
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
  return softmax(logits);
}

/**
 * Wrap validated weights in a judge. Feature width mismatches return `unrelated`.
 */
export function createJudge(weights: JudgeWeights): FreshnessJudge {
  return {
    score(pair: PairText): JudgePrediction {
      const features = buildPairFeatures(pair);
      if (features.length !== FEATURE_DIM || features.length !== weights.inputDim) {
        return { label: 'unrelated', confidence: 0 };
      }
      const probs = forward(weights, features);
      let best = 0;
      for (let i = 1; i < probs.length; i++) {
        if ((probs[i] ?? 0) > (probs[best] ?? 0)) best = i;
      }
      const label = JUDGE_LABELS[best] ?? 'unrelated';
      return { label, confidence: probs[best] ?? 0 };
    },
  };
}

function softmax(logits: number[]): number[] {
  const max = Math.max(...logits);
  const exps = logits.map((v) => Math.exp(v - max));
  const sum = exps.reduce((acc, v) => acc + v, 0) || 1;
  return exps.map((v) => v / sum);
}
