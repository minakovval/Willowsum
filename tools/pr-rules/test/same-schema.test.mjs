// CICD-02@PoC item 15: «old code + new schema» (ARC-03 FR 4) is skipped only when nothing that builds the schema
// differs. The tool lives in tools/ci-gates; its tests are here because CI runs this folder.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DIRS, FILES, MIGRATIONS, MODULES_DIR } from '../../ci-gates/same-schema.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const TOOL = path.join(ROOT, 'tools/ci-gates/same-schema.mjs');
const MIGRATION = `${MODULES_DIR}/ledger/${MIGRATIONS}/0001_a.sql`;

const write = (root, rel, text = rel) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};
const remove = (root, rel) => fs.rmSync(path.join(root, rel), { recursive: true });
const run = (...args) => spawnSync(process.execPath, [TOOL, ...args], { encoding: 'utf8' });

function pair(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'same-schema-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const base = path.join(tmp, 'base');
  const next = path.join(tmp, 'next');
  for (const rel of [...FILES, ...DIRS.map((d) => `${d}/x.ts`), MIGRATION]) write(base, rel);
  fs.cpSync(base, next, { recursive: true });
  return { base, next };
}

test('CICD-02 same-schema: identical trees, or a change outside the schema inputs → 0', (t) => {
  const { base, next } = pair(t);
  assert.equal(run(base, next).status, 0);
  for (const rel of [`${MODULES_DIR}/ledger/application/a.ts`, `${MODULES_DIR}/ledger/a.test.ts`, 'apps/web/src/a.tsx']) write(next, rel);
  assert.equal(run(base, next).status, 0);
});

const CHANGES = {
  'a changed migration': (next) => write(next, MIGRATION, 'other'),
  'an added migration': (next) => write(next, `${MODULES_DIR}/ledger/${MIGRATIONS}/0002_b.sql`),
  'a removed migration': (next) => {
    write(next, `${MODULES_DIR}/ledger/${MIGRATIONS}/0002_b.sql`);
    remove(next, MIGRATION);
  },
  'migrations of a new module': (next) => write(next, `${MODULES_DIR}/goals/${MIGRATIONS}/0001_g.sql`),
  'the runner': (next) => write(next, 'apps/api/scripts/x.ts', 'other'),
  'the platform code': (next) => write(next, 'apps/api/src/platform/db/new.ts'),
  ...Object.fromEntries(FILES.map((rel) => [rel, (next) => write(next, rel, 'other')])),
};

test('CICD-02 same-schema: a difference in any compared path, on either side → 1, naming the file', (t) => {
  for (const [name, change] of Object.entries(CHANGES)) {
    const { base, next } = pair(t);
    change(next);
    for (const args of [[base, next], [next, base]]) {
      const out = run(...args);
      assert.equal(out.status, 1, `${name}: ${out.stdout}`);
      assert.match(out.stdout, /^(differs|on one side only): \S+/, name);
    }
  }
});

test('CICD-02 same-schema: fails closed', (t) => {
  const both = (change) => {
    const { base, next } = pair(t);
    change(base);
    change(next);
    return run(base, next).status;
  };
  for (const rel of [...FILES, ...DIRS, MODULES_DIR]) assert.notEqual(both((r) => remove(r, rel)), 0, `missing ${rel}`);
  assert.notEqual(both((r) => remove(r, MIGRATION)), 0, 'no migrations');
  // Not readable as a file: a folder in its place (chmod does not stop root).
  assert.notEqual(both((r) => {
    remove(r, 'package.json');
    write(r, 'package.json/x');
  }), 0, 'a folder for a file');
  for (const rel of ['package.json', 'apps/api/scripts/x.ts', 'apps/api/src/platform', MIGRATION, `${MODULES_DIR}/ledger`]) {
    const status = both((r) => {
      fs.renameSync(path.join(r, rel), path.join(r, 'moved'));
      fs.symlinkSync(path.join(r, 'moved'), path.join(r, rel));
    });
    assert.notEqual(status, 0, `symlink ${rel}`);
  }
  const { base, next } = pair(t);
  for (const args of [[], [base], [base, next, next], [base, ''], [base, `${next}-absent`]]) {
    assert.notEqual(run(...args).status, 0, args.join(' '));
  }
  // Started through a symlinked folder it still compares, rather than doing nothing and exiting 0.
  const linked = path.join(path.dirname(base), 'tool');
  fs.symlinkSync(path.dirname(TOOL), linked);
  write(next, MIGRATION, 'other');
  assert.equal(spawnSync(process.execPath, [path.join(linked, 'same-schema.mjs'), base, next]).status, 1);
});

// Every file the runner loads or names, followed from its source, so a new import cannot escape the comparison.
test('CICD-02 same-schema: the import closure of scripts/migrate.ts is inside the compared set', () => {
  const inSet = (rel) => FILES.includes(rel) || DIRS.some((d) => rel.startsWith(`${d}/`));
  const todo = ['apps/api/scripts/migrate.ts'];
  const seen = new Set();
  while (todo.length) {
    const file = todo.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    assert.ok(inSet(file), `outside the compared set: ${file}`);
    if (!/\.[cm]?[jt]s$/.test(file)) continue;
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.doesNotMatch(text, /\b(?:import|require)\s*\(\s*(?!["'])[^)\s]/, `computed import in ${file}`);
    for (const m of text.matchAll(/(?:\bfrom\s*|^\s*import\s*|\b(?:import|require)\s*\(\s*)["']([^"'\n]+)["']/gm)) {
      // node: and npm packages are pinned by the lockfile; a workspace package or an alias is source not compared.
      assert.doesNotMatch(m[1], /^(@willowsum\/|#|\/|file:)/, `${file} imports ${m[1]}`);
    }
    for (const m of text.matchAll(/["'`](\.{1,2}\/[^"'`\n]*)["'`]/g)) {
      const target = path.posix.join(path.posix.dirname(file), m[1]);
      // The modules folder itself: the runner reads only each module's migrations in it (checked below).
      if (target !== MODULES_DIR) todo.push(target);
    }
  }
  assert.ok(seen.has('apps/api/src/platform/db/migrate.ts') && seen.has('apps/api/module-rules.json'), [...seen].join(' '));
  const runner = fs.readFileSync(path.join(ROOT, 'apps/api/src/platform/db/migrate.ts'), 'utf8');
  assert.deepEqual([...runner.matchAll(/source\.modulesDir\b.*/g)].map((m) => m[0]), [`source.modulesDir, module, "${MIGRATIONS}");`]);
});

test('CICD-02: the compatibility step skips only on the tool’s success, and runs vitest otherwise', () => {
  const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/pr-checks.yml'), 'utf8');
  const step = wf.split(/^ {6}- /m).find((s) => s.startsWith('name: Old code + new schema'));
  assert.match(step, /^ {8}if: matrix\.part == 'checks'$/m);
  assert.match(step, /^ {8}run: \|\n(?: {10}.*\n)*? {10}if node tools\/ci-gates\/same-schema\.mjs \.base \.; then\n {12}echo ".*"\n {12}exit 0\n {10}fi\n {10}cd \.base\n {10}pnpm install --frozen-lockfile\n {10}pnpm --filter @willowsum\/api exec vitest run --config vitest\.integration\.config\.ts src\/modules /m);
});
