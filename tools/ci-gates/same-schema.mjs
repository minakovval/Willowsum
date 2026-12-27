// CICD-02@PoC item 15: exit 0 only when everything that builds the database schema is byte-identical in two checkouts;
// then «old code + new schema» (ARC-03 FR 4) has nothing new to prove. Anything unclear is «not the same» (exit 2).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const FILES = [
  'apps/api/module-rules.json',
  'apps/api/schema-exemptions.json',
  'apps/api/package.json',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  '.npmrc',
  '.github/workflows/pr-checks.yml',
  'tools/ci-gates/same-schema.mjs',
];
export const DIRS = ['apps/api/scripts', 'apps/api/src/platform'];
export const MODULES_DIR = 'apps/api/src/modules';
export const MIGRATIONS = 'adapters/db/migrations';

/** `lstat` of every step from the root: a symlink anywhere on the way is refused. `null` when the path is absent. */
function stat(root, rel) {
  let at = root;
  let found = null;
  for (const part of rel.split('/')) {
    at = path.join(at, part);
    found = fs.lstatSync(at, { throwIfNoEntry: false }) ?? null;
    if (!found) return null;
    if (found.isSymbolicLink()) throw new Error(`symlink: ${at}`);
  }
  return found;
}

function walk(root, rel) {
  return fs.readdirSync(path.join(root, rel)).flatMap((name) => {
    const child = `${rel}/${name}`;
    const found = stat(root, child);
    if (found?.isDirectory()) return walk(root, child);
    if (found?.isFile()) return [child];
    throw new Error(`not a regular file: ${path.join(root, child)}`);
  });
}

/** The compared files that one checkout has. */
function compared(root) {
  const files = FILES.filter((rel) => {
    const found = stat(root, rel);
    if (found && !found.isFile()) throw new Error(`not a file: ${path.join(root, rel)}`);
    return found !== null;
  });
  for (const dir of DIRS) if (stat(root, dir)) files.push(...walk(root, dir));
  const migrations = fs
    .readdirSync(path.join(root, MODULES_DIR))
    .map((module) => `${MODULES_DIR}/${module}`)
    .filter((dir) => stat(root, dir).isDirectory() && stat(root, `${dir}/${MIGRATIONS}`))
    .flatMap((dir) => walk(root, `${dir}/${MIGRATIONS}`));
  if (!migrations.some((f) => f.endsWith('.sql'))) throw new Error(`no migrations under ${root}`);
  return [...files, ...migrations];
}

/** The first difference in words, or `null` when the two checkouts build the same schema. Throws when it cannot tell. */
export function schemaDifference(base, next) {
  const a = new Set(compared(base));
  const b = new Set(compared(next));
  for (const rel of [...FILES, ...DIRS]) {
    if (!stat(base, rel) && !stat(next, rel)) return `missing on both sides: ${rel}`;
  }
  for (const rel of [...new Set([...a, ...b])].sort()) {
    if (!a.has(rel) || !b.has(rel)) return `on one side only: ${rel}`;
    if (!fs.readFileSync(path.join(base, rel)).equals(fs.readFileSync(path.join(next, rel)))) return `differs: ${rel}`;
  }
  return null;
}

// Compared by real path: a mismatch would skip the whole body and exit 0, which reads as «same».
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  try {
    if (args.length !== 2 || args.some((a) => !a)) throw new Error('usage: same-schema.mjs <base-dir> <new-dir>');
    const difference = schemaDifference(args[0], args[1]);
    console.log(difference ?? 'same schema inputs');
    process.exitCode = difference === null ? 0 : 1;
  } catch (error) {
    console.log(`cannot compare: ${error.message}`);
    process.exitCode = 2;
  }
}
