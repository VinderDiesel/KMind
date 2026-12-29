import { copyFileSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Copy SQL migration used by SqliteStore. */
const sqlSrc = join(root, 'packages/core/src/storage/migrations/schema.sql');
const sqlDest = join(root, 'packages/core/dist/storage/migrations/schema.sql');
mkdirSync(dirname(sqlDest), { recursive: true });
copyFileSync(sqlSrc, sqlDest);

/** Copy platform builtin YAML descriptors next to compiled registry. */
const builtinsSrc = join(root, 'packages/core/src/platforms/builtins');
const builtinsDest = join(root, 'packages/core/dist/platforms/builtins');
mkdirSync(builtinsDest, { recursive: true });
for (const name of readdirSync(builtinsSrc)) {
  const from = join(builtinsSrc, name);
  if (!statSync(from).isFile()) continue;
  if (!name.endsWith('.yaml') && !name.endsWith('.yml')) continue;
  copyFileSync(from, join(builtinsDest, name));
}

/** Copy session vault hooks/plugins next to compiled platform helpers. */
const hooksSrc = join(root, 'packages/core/src/platforms/hooks');
const hooksDest = join(root, 'packages/core/dist/platforms/hooks');
copyHooksTree(hooksSrc, hooksDest);

function copyHooksTree(from, to) {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    const src = join(from, name);
    const dest = join(to, name);
    if (statSync(src).isDirectory()) copyHooksTree(src, dest);
    else copyFileSync(src, dest);
  }
}
