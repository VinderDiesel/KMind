import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { FEATURE_DIM, buildPairFeatures, } from '../src/features.js';
import { JUDGE_LABELS } from '../src/schema.js';
const PairRowSchema = z.object({
    label: z.enum(JUDGE_LABELS),
    newTitle: z.string().trim().min(1),
    newBody: z.string().trim().min(1),
    newProject: z.string().trim().min(1),
    newType: z.string().trim().min(1).optional(),
    newTimestamp: z.string().trim().min(1).optional(),
    candidateTitle: z.string().trim().min(1),
    candidateBody: z.string().trim().min(1),
    candidateProject: z.string().trim().min(1),
    candidateType: z.string().trim().min(1),
    candidateTimestamp: z.string().trim().min(1),
});
const AuditRowSchema = z.object({
    kind: z.string().optional(),
    action: z.string().optional(),
    candidateId: z.string().optional(),
    replacementId: z.string().optional(),
});
/**
 * Load hand-written or audit-resolved pairs. Each line is one JSON object.
 * @throws {Error} when a line is empty of pairs or fails validation
 */
export function loadPairJsonl(filePath) {
    const text = readFileSync(filePath, 'utf8');
    const rows = [];
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]?.trim() ?? '';
        if (!line)
            continue;
        let json;
        try {
            json = JSON.parse(line);
        }
        catch {
            throw new Error(`${filePath}:${i + 1} 不是合法 JSON`);
        }
        const parsed = PairRowSchema.safeParse(json);
        if (!parsed.success) {
            throw new Error(`${filePath}:${i + 1} ${parsed.error.issues[0]?.message ?? '字段无效'}`);
        }
        const pair = {
            newTitle: parsed.data.newTitle,
            newBody: parsed.data.newBody,
            newProject: parsed.data.newProject,
            ...(parsed.data.newType ? { newType: parsed.data.newType } : {}),
            ...(parsed.data.newTimestamp ? { newTimestamp: parsed.data.newTimestamp } : {}),
            candidateTitle: parsed.data.candidateTitle,
            candidateBody: parsed.data.candidateBody,
            candidateProject: parsed.data.candidateProject,
            candidateType: parsed.data.candidateType,
            candidateTimestamp: parsed.data.candidateTimestamp,
        };
        const features = buildPairFeatures(pair);
        if (features.length !== FEATURE_DIM) {
            throw new Error(`${filePath}:${i + 1} 特征宽度不是 ${FEATURE_DIM}`);
        }
        rows.push({ label: parsed.data.label, pair, features });
    }
    if (rows.length === 0)
        throw new Error(`${filePath} 没有样本`);
    return rows;
}
/**
 * Turn confirmed supersede outcomes into in-memory pairs.
 * Suggestion rows and lone deprecate rows are ignored. Card text is not written back.
 */
export function loadAuditSupersedes(auditDir, knowledgeDir) {
    const cards = indexKnowledgeCards(knowledgeDir);
    const rows = [];
    for (const file of listJsonl(auditDir)) {
        const text = readFileSync(file, 'utf8');
        for (const line of text.split(/\r?\n/)) {
            const trimmed = line.trim();
            if (!trimmed)
                continue;
            let json;
            try {
                json = JSON.parse(trimmed);
            }
            catch {
                continue;
            }
            const parsed = AuditRowSchema.safeParse(json);
            if (!parsed.success)
                continue;
            if (parsed.data.kind !== 'outcome')
                continue;
            if (parsed.data.action !== 'supersede' && parsed.data.action !== 'capture_supersedes') {
                continue;
            }
            const oldId = parsed.data.candidateId;
            const newId = parsed.data.replacementId;
            if (!oldId || !newId)
                continue;
            const older = cards.get(oldId);
            const newer = cards.get(newId);
            if (!older || !newer)
                continue;
            const pair = {
                newTitle: newer.title,
                newBody: newer.body,
                newProject: newer.project,
                newType: newer.type,
                newTimestamp: newer.timestamp,
                candidateTitle: older.title,
                candidateBody: older.body,
                candidateProject: older.project,
                candidateType: older.type,
                candidateTimestamp: older.timestamp,
            };
            rows.push({
                label: 'supersedes',
                pair,
                features: buildPairFeatures(pair),
            });
        }
    }
    return rows;
}
function indexKnowledgeCards(knowledgeDir) {
    const root = path.resolve(knowledgeDir);
    const found = new Map();
    const stack = [root];
    while (stack.length > 0) {
        const dir = stack.pop();
        if (!dir)
            break;
        let entries = [];
        try {
            entries = readdirSync(dir);
        }
        catch {
            continue;
        }
        for (const name of entries) {
            if (name === 'raw' || name === 'audit' || name === 'node_modules')
                continue;
            const full = path.join(dir, name);
            const resolved = path.resolve(full);
            if (!resolved.startsWith(root + path.sep) && resolved !== root)
                continue;
            let info;
            try {
                info = statSync(resolved);
            }
            catch {
                continue;
            }
            if (info.isDirectory()) {
                stack.push(resolved);
                continue;
            }
            if (!name.endsWith('.md') || info.size > 1_000_000)
                continue;
            const card = parseCard(readFileSync(resolved, 'utf8'));
            if (card)
                found.set(card.id, card.fields);
        }
    }
    return found;
}
function parseCard(text) {
    if (!text.startsWith('---'))
        return null;
    const end = text.indexOf('\n---', 3);
    if (end < 0)
        return null;
    const front = text.slice(3, end);
    const id = frontField(front, 'id');
    const title = frontField(front, 'title');
    const project = frontField(front, 'project');
    const type = frontField(front, 'type');
    const timestamp = frontField(front, 'timestamp');
    if (!id || !title || !project || !type || !timestamp)
        return null;
    const body = text.slice(end + 4).trim();
    if (!body)
        return null;
    return { id, fields: { title, body: body.slice(0, 500), project, type, timestamp } };
}
function frontField(front, key) {
    const match = new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(front);
    if (!match?.[1])
        return undefined;
    let value = match[1].trim();
    if ((value.startsWith("'") && value.endsWith("'")) ||
        (value.startsWith('"') && value.endsWith('"'))) {
        value = value.slice(1, -1);
    }
    return value.trim() || undefined;
}
function listJsonl(dir) {
    let names = [];
    try {
        names = readdirSync(dir);
    }
    catch {
        return [];
    }
    return names
        .filter((name) => name.endsWith('.jsonl'))
        .map((name) => path.join(dir, name))
        .sort();
}
