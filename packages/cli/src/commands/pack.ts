import { DEFAULT_PACK_MAX_CHARS, type SearchScope } from '@kmind/core';
import { resolveScopeContext, type AppContext } from '../context.js';
import { success } from '../exit.js';
import { hint, id, muted, style, title, vaultTag } from '../style.js';

/**
 * Build ADR-002 Context Pack (structured recall for Agents).
 * Default: dual-vault (project + personal).
 */
export async function cmdPack(
  ctx: AppContext,
  options: {
    id?: string;
    query?: string;
    project?: string;
    type?: string;
    depth?: number;
    neighborCap?: number;
    /** Progressive disclosure tier: brief | standard | full (default standard). */
    detail?: string;
    /** Total serialized pack char budget (default by detail tier). */
    maxChars?: number | string;
    includeStale?: boolean;
    asOf?: string;
    files?: string[];
    symbols?: string[];
    diff?: string;
    scope?: SearchScope;
    noExperience?: boolean;
    vault?: string;
  },
): Promise<void> {
  const scoped = await resolveScopeContext({
    vault: options.vault,
    json: ctx.json,
    scope: options.scope,
    noExperience: options.noExperience,
  });
  const detailArg = options.detail?.trim();
  const detail =
    detailArg === 'brief' || detailArg === 'standard' || detailArg === 'full'
      ? detailArg
      : undefined;
  const rawMaxChars = options.maxChars;
  const maxCharsNum =
    rawMaxChars === undefined || rawMaxChars === ''
      ? undefined
      : Number(rawMaxChars);
  const validMaxChars =
    maxCharsNum !== undefined && Number.isFinite(maxCharsNum) && maxCharsNum > 0
      ? maxCharsNum
      : undefined;
  const invalidMaxChars =
    rawMaxChars !== undefined && rawMaxChars !== '' && validMaxChars === undefined;
  const pack = await scoped.engine.pack({
    id: options.id,
    query: options.query,
    project: options.project,
    type: options.type as never,
    depth: options.depth,
    neighborCap: options.neighborCap,
    ...(detail ? { detail } : {}),
    ...(validMaxChars !== undefined ? { maxChars: validMaxChars } : {}),
    includeStale: options.includeStale,
    asOf: options.asOf,
    ...(options.files?.length ? { files: options.files } : {}),
    ...(options.symbols?.length ? { symbols: options.symbols } : {}),
    ...(options.diff ? { diff: options.diff } : {}),
    source: 'cli',
    ...(options.scope ? { scope: options.scope } : {}),
  } as Parameters<typeof scoped.engine.pack>[0]);
  if (detailArg && !detail) {
    pack.hints.push(`invalid detail=${detailArg}，已回落 standard`);
  }
  if (invalidMaxChars) {
    pack.hints.push(
      `invalid max_chars=${rawMaxChars}，已回落默认 ${DEFAULT_PACK_MAX_CHARS[detail ?? 'standard']}`,
    );
  }
  if (ctx.json) {
    success(pack, true);
    return;
  }
  if (!pack.focus) {
    process.stdout.write(
      `${style.yellow('No focus.')}\n${pack.hints.map((h) => hint(h)).join('\n')}\n`,
    );
    return;
  }
  const tag = vaultTag(pack.focus.vault);
  process.stdout.write(
    `${style.bold('Pack')} ${muted(`v${pack.version}`)} ${tag} focus=${id(pack.focus.id)} ${title(pack.focus.title)} ${muted(`(${pack.focus.type})`)}\n`,
  );
  process.stdout.write(
    `  ${muted(`anchors=${pack.codeAnchors.length} neighbors=${pack.neighborhood?.nodes.length ?? 0} related=${pack.related.length} alts=${pack.alternatives.length}`)}\n`,
  );
  if (pack.problemStatus) {
    process.stdout.write(
      `  ${style.cyan('problemStatus')}=${pack.problemStatus.status} — ${pack.problemStatus.summary}\n`,
    );
  }
  for (const h of pack.hints) {
    process.stdout.write(`  ${hint(`hint: ${h}`)}\n`);
  }
  if (pack.focus.summary) {
    process.stdout.write(`  ${muted('summary')}: ${pack.focus.summary}\n`);
  }
  if (pack.focus.scenario) {
    process.stdout.write(`  ${muted('scenario')}: ${pack.focus.scenario}\n`);
  }
  if (pack.focus.boundary) {
    process.stdout.write(`  ${muted('boundary')}: ${pack.focus.boundary}\n`);
  }
  if (pack.focus.verification) {
    process.stdout.write(
      `  ${muted('verification')}: ${pack.focus.verification}\n`,
    );
  }
  if (pack.focus.bodyExcerpt) {
    process.stdout.write(`\n${muted('--- focus excerpt ---')}\n`);
    process.stdout.write(`${pack.focus.bodyExcerpt}\n`);
  }
  if (pack.nextQueries && pack.nextQueries.length > 0) {
    process.stdout.write(`\n${muted('--- next ---')}\n`);
    for (const q of pack.nextQueries) process.stdout.write(`${q}\n`);
  }
}
