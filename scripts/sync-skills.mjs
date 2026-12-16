#!/usr/bin/env node
// Mirror repo `skills/<name>/` (canonical) into `packages/cli/skills/` (shipped).
// Runs before `pnpm build` so the published CLI never carries stale skills.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcRoot = path.join(root, 'skills');
const destRoot = path.join(root, 'packages', 'cli', 'skills');

function skillNames(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(path.join(dir, e.name, 'SKILL.md')))
    .map((e) => e.name)
    .sort();
}

const names = skillNames(srcRoot);
if (names.length === 0) {
  console.error('[sync-skills] no skills found under skills/');
  process.exit(1);
}

mkdirSync(destRoot, { recursive: true });
for (const existing of skillNames(destRoot)) {
  if (!names.includes(existing)) {
    rmSync(path.join(destRoot, existing), { recursive: true, force: true });
  }
}
for (const name of names) {
  const dest = path.join(destRoot, name);
  rmSync(dest, { recursive: true, force: true });
  cpSync(path.join(srcRoot, name), dest, {
    recursive: true,
    filter: (p) => !path.basename(p).startsWith('.'),
  });
}

console.log(`[sync-skills] synced ${names.join(', ')} → packages/cli/skills`);
