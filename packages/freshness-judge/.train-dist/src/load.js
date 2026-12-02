import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createJudge } from './infer.js';
import { ManifestSchema, WeightsSchema } from './schema.js';
/**
 * Load a judge from `dir/weights.json` plus optional `manifest.json`.
 * Missing file or schema mismatch returns null so callers keep the rule path.
 */
export function loadFreshnessJudge(dir) {
    try {
        const weightsPath = path.join(dir, 'weights.json');
        if (!existsSync(weightsPath))
            return null;
        const weightsJson = JSON.parse(readFileSync(weightsPath, 'utf8'));
        const weights = WeightsSchema.safeParse(weightsJson);
        if (!weights.success)
            return null;
        const manifestPath = path.join(dir, 'manifest.json');
        if (existsSync(manifestPath)) {
            const manifestJson = JSON.parse(readFileSync(manifestPath, 'utf8'));
            const manifest = ManifestSchema.safeParse(manifestJson);
            if (!manifest.success)
                return null;
            if (manifest.data.inputDim !== weights.data.inputDim ||
                manifest.data.hiddenDim !== weights.data.hiddenDim) {
                return null;
            }
        }
        return createJudge(weights.data);
    }
    catch {
        return null;
    }
}
/**
 * Walk parents of `startDir` for `packages/freshness-judge/artifact/weights.json`.
 * Returns the artifact directory, or null when no weights are present.
 */
export function resolveFreshnessModelDir(startDir) {
    let dir = path.resolve(startDir);
    for (let i = 0; i < 8; i++) {
        const artifact = path.join(dir, 'packages', 'freshness-judge', 'artifact');
        if (existsSync(path.join(artifact, 'weights.json')))
            return artifact;
        const parent = path.dirname(dir);
        if (parent === dir)
            break;
        dir = parent;
    }
    return null;
}
