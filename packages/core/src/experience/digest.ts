import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  EXPERIENCE_DIGEST_VERSION,
  ExperienceDigestSchema,
  PERSONAL_EXPERIENCE_PROJECT,
  type ExperienceDigest,
  type ExperienceDigestItem,
  type KnowledgeAsset,
} from '@kmind/shared';
import type { Vault } from '../storage/vault.js';
import type { SqliteStore } from '../storage/sqlite-store.js';
import { listExperienceCandidates } from './candidates.js';
import { loadTaxonomy } from './taxonomy.js';
import { loadPersonalSyncState } from './sync-state.js';
import { isCurrent } from '../lifecycle/freshness.js';
import { classifyExperienceDraft } from './pattern-contract.js';

const DIGESTS_DIRNAME = 'experience-digests';

/**
 * Directory for daily experience digests under audit/.
 */
export function experienceDigestsDir(vault: Vault): string {
  return path.join(vault.auditDir, DIGESTS_DIRNAME);
}

/**
 * Build and persist a daily personal-experience digest (review entrypoint).
 */
export async function buildExperienceDigest(
  vault: Vault,
  store: SqliteStore,
  options: { date?: string; now?: Date } = {},
): Promise<ExperienceDigest> {
  const now = options.now ?? new Date();
  const date = options.date ?? now.toISOString().slice(0, 10);
  const dayStart = `${date}T00:00:00.000Z`;
  const dayEnd = `${date}T23:59:59.999Z`;

  const assets = await store.queryAssets({
    project: PERSONAL_EXPERIENCE_PROJECT,
    limit: 100_000,
  });
  const candidates = await listExperienceCandidates(vault, { status: 'open' });
  const taxonomy = await loadTaxonomy(vault);
  const syncState = await loadPersonalSyncState(vault);

  const items: ExperienceDigestItem[] = [];

  for (const asset of assets) {
    const language =
      typeof asset.metadata.language === 'string'
        ? asset.metadata.language
        : undefined;
    const industry =
      typeof asset.metadata.industry === 'string'
        ? asset.metadata.industry
        : undefined;
    if (asset.status === 'draft') {
      const cls = classifyExperienceDraft(asset);
      const severity =
        cls.kind === 'incomplete'
          ? 'high'
          : cls.kind === 'pattern'
            ? 'medium'
            : 'low';
      items.push({
        kind: 'candidate',
        severity,
        language,
        industry,
        assetId: asset.id,
        title: asset.title,
        message: `${cls.label}｜待确认草稿（mine/自动）${asset.metadata?.mineUnitId ? ` unit=${String(asset.metadata.mineUnitId)}` : ''}；晋升前须含「适用场景/适用边界」`,
        confidence: asset.confidence,
      });
    }
    if (asset.timestamp >= dayStart && asset.timestamp <= dayEnd) {
      items.push({
        kind: 'new_asset',
        severity: 'low',
        language,
        industry,
        assetId: asset.id,
        title: asset.title,
        message: `新增经验卡 ${asset.id} (${asset.status})`,
        confidence: asset.confidence,
      });
    }
    if (!isCurrent(asset, now)) {
      items.push({
        kind: 'retire_suggest',
        severity: 'medium',
        language,
        industry,
        assetId: asset.id,
        title: asset.title,
        message: `建议淘汰或刷新：状态/过期/已替代 (${asset.status})`,
        confidence: asset.confidence,
      });
    }
  }

  for (const c of candidates) {
    items.push({
      kind: 'candidate',
      severity: c.confidence < 0.55 ? 'high' : 'medium',
      language: c.language,
      industry: c.industry,
      candidateId: c.id,
      title: c.title,
      message: `待确认候选 (${c.sourceKind}, confidence=${c.confidence})`,
      confidence: c.confidence,
    });
    for (const hit of c.dedupHits) {
      if (hit.kind === 'duplicate' || hit.kind === 'supersedes') {
        items.push({
          kind: 'merge_suggest',
          severity: 'medium',
          language: c.language,
          industry: c.industry,
          candidateId: c.id,
          assetId: hit.assetId,
          title: c.title,
          message: `建议与 ${hit.assetId} ${hit.kind} (score=${hit.score.toFixed(2)})`,
          confidence: hit.score,
        });
      }
    }
  }

  for (const lang of taxonomy.languages) {
    if (lang.industries.length === 0) {
      items.push({
        kind: 'taxonomy_gap',
        severity: 'low',
        language: lang.id,
        title: lang.label,
        message: `语言 ${lang.id} 无行业桶`,
      });
    }
    for (const asset of assets) {
      if (readMeta(asset, 'language') !== lang.id) continue;
      if (readMeta(asset, 'isLanguageHub') === true) continue;
      if (readMeta(asset, 'isIndustryHub') === true) continue;
      const industry = readMeta(asset, 'industry');
      if (
        typeof industry === 'string' &&
        !lang.industries.some((i) => i.id === industry)
      ) {
        items.push({
          kind: 'taxonomy_gap',
          severity: 'medium',
          language: lang.id,
          industry,
          assetId: asset.id,
          title: asset.title,
          message: `卡片行业 ${industry} 未登记在 taxonomy`,
        });
      }
    }
  }

  const syncMsg = syncState.remote
    ? `remote=${syncState.remote} branch=${syncState.branch} ahead=${syncState.ahead ?? '?'} behind=${syncState.behind ?? '?'} lastOk=${String(syncState.lastOk)}`
    : '未配置 Git remote（kmind experience sync init）';
  items.push({
    kind: 'sync_status',
    severity: syncState.lastOk === false ? 'high' : 'low',
    title: 'Git sync',
    message: syncMsg,
  });

  const digest = ExperienceDigestSchema.parse({
    version: EXPERIENCE_DIGEST_VERSION,
    date,
    generatedAt: now.toISOString(),
    vaultPath: vault.root,
    summary: {
      newAssets: items.filter((i) => i.kind === 'new_asset').length,
      updatedAssets: items.filter((i) => i.kind === 'updated_asset').length,
      openCandidates: items.filter((i) => i.kind === 'candidate').length,
      mergeSuggests: items.filter((i) => i.kind === 'merge_suggest').length,
      retireSuggests: items.filter((i) => i.kind === 'retire_suggest').length,
      taxonomyGaps: items.filter((i) => i.kind === 'taxonomy_gap').length,
    },
    items,
  });

  await persistDigest(vault, digest);
  return digest;
}

/**
 * Load a previously generated digest by date.
 */
export async function loadExperienceDigest(
  vault: Vault,
  date: string,
): Promise<ExperienceDigest | null> {
  const file = path.join(experienceDigestsDir(vault), `${date}.json`);
  try {
    const raw = await fs.readFile(file, 'utf8');
    return ExperienceDigestSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

/**
 * Render digest as Markdown for CLI / mail-style preview.
 */
export function renderExperienceDigestMarkdown(
  digest: ExperienceDigest,
): string {
  const lines = [
    `# 个人经验库日报 ${digest.date}`,
    '',
    `生成于: ${digest.generatedAt}`,
    `Vault: ${digest.vaultPath}`,
    '',
    '## 摘要',
    '',
    `- 新增卡: ${digest.summary.newAssets}`,
    `- 待确认候选: ${digest.summary.openCandidates}`,
    `- 合并建议: ${digest.summary.mergeSuggests}`,
    `- 淘汰建议: ${digest.summary.retireSuggests}`,
    `- 词表缺口: ${digest.summary.taxonomyGaps}`,
    '',
  ];

  const byKind = new Map<string, ExperienceDigestItem[]>();
  for (const item of digest.items) {
    const list = byKind.get(item.kind) ?? [];
    list.push(item);
    byKind.set(item.kind, list);
  }

  for (const [kind, list] of byKind) {
    lines.push(`## ${kind}`, '');
    for (const item of list) {
      const loc = [item.language, item.industry].filter(Boolean).join('/');
      const id = item.assetId ?? item.candidateId ?? '';
      lines.push(
        `- **[${item.severity}]** ${item.title}${loc ? ` (${loc})` : ''}${id ? ` \`${id}\`` : ''}`,
      );
      lines.push(`  - ${item.message}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

async function persistDigest(
  vault: Vault,
  digest: ExperienceDigest,
): Promise<void> {
  const dir = experienceDigestsDir(vault);
  await fs.mkdir(dir, { recursive: true });
  const jsonPath = path.join(dir, `${digest.date}.json`);
  const mdPath = path.join(dir, `${digest.date}.md`);
  const tmp = `${jsonPath}.${process.pid}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(digest, null, 2)}\n`, 'utf8');
  await fs.rename(tmp, jsonPath);
  await fs.writeFile(mdPath, renderExperienceDigestMarkdown(digest), 'utf8');
}

function readMeta(asset: KnowledgeAsset, key: string): unknown {
  return asset.metadata?.[key];
}
