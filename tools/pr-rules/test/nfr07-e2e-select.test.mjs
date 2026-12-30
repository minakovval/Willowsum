// NFR-07@poc, owner decision 2026-12-12 (b): a PR runs the e2e specs the changed interface files affect.
// The real tree answers the #1542 case; a throw-away tree answers the fail-safe cases.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { jobsToRun } from '../lib/ci-paths.mjs';
import { selectE2e, importsOf } from '../lib/e2e-select.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const files = (...names) => names.map((filename) => ({ filename, status: 'modified' }));
const E2E = 'apps/web/e2e/';

test('#1542: the FIN-03 details screen selects the specs that open a transaction', () => {
  for (const f of ['apps/web/src/transactions/TransactionDetailPage.tsx', 'apps/web/src/transactions/DetailEdits.tsx']) {
    const sel = selectE2e(files(f), { root: ROOT });
    assert.equal(sel.run, true, f);
    assert.equal(sel.all, false, f);
    assert.ok(sel.specs.includes('fin03e-edit-transaction.spec.ts'), f);
    assert.ok(sel.specs.includes('flw41-merchants.spec.ts'), f);
    assert.ok(!sel.specs.includes('goal-spend.spec.ts') || sel.specs.length < 75, f);
  }
});

test('a screen of one area does not select the specs of another area', () => {
  const sel = selectE2e(files('apps/web/src/accounts/AccountsPage.tsx'), { root: ROOT });
  assert.equal(sel.all, false);
  assert.ok(sel.specs.includes('new-account.spec.ts'));
  assert.ok(!sel.specs.includes('fin03e-edit-transaction.spec.ts'));
});

test('a docs-only PR and a unit-test-only change select none', () => {
  assert.deepEqual(selectE2e(files('docs/requirements/fin/FIN-03.md', 'AGENTS.md'), { root: ROOT }), { run: false, all: false, specs: [] });
  const t = selectE2e(files('apps/web/src/transactions/bud01-category-field.test.tsx'), { root: ROOT });
  assert.deepEqual(t, { run: false, all: false, specs: [] });
});

test('harness, pipeline and toolchain changes select every spec', () => {
  for (const f of ['apps/web/e2e/world.ts', 'apps/web/e2e/playwright.config.ts', 'apps/web/e2e/screens.json', 'apps/api/test/e2e-support.ts',
    'apps/web/package.json', '.github/workflows/pr-checks.yml', 'tools/pr-rules/lib/e2e-select.mjs', 'pnpm-lock.yaml']) {
    assert.deepEqual({ ...selectE2e(files(f), { root: ROOT }), specs: [] }, { run: true, all: true, specs: [] }, f);
  }
});

test('a changed spec selects itself; a truncated or empty list selects all', () => {
  assert.deepEqual(selectE2e(files(`${E2E}auth.spec.ts`), { root: ROOT }), { run: true, all: false, specs: ['auth.spec.ts'] });
  assert.equal(selectE2e(files('apps/web/src/App.tsx'), { root: ROOT, truncated: true }).all, true);
  assert.equal(selectE2e([], { root: ROOT }).all, true);
});

test('shell files, shared packages and unmapped web files select every spec (fail safe)', () => {
  for (const f of ['apps/web/src/auth/session.ts', 'packages/domain-kernel/src/index.ts', 'apps/web/vite.config.ts', 'apps/web/src/import/does-not-exist-any-more.tsx']) {
    assert.equal(selectE2e(files(f), { root: ROOT }).all, true, f);
  }
  // owner 2026-12-23: the shell outside sign-in, money entry and import, and ui and i18n alone, wait for main
  // owner 2026-12-30: UI source runs the accessibility spec and nothing wider; i18n alone runs nothing.
  for (const f of ['apps/web/src/App.tsx', 'apps/web/src/main.tsx', 'apps/web/src/pages/AppLayout.tsx', 'packages/ui/src/index.ts']) {
    assert.deepEqual(selectE2e(files(f), { root: ROOT }), { run: true, all: false, specs: ['ds06-a11y-v2.spec.ts'] }, f);
  }
  assert.equal(selectE2e(files('packages/i18n/src/uk.ts'), { root: ROOT }).run, false);
});

test('a renamed file counts both names', () => {
  const sel = selectE2e([{ filename: 'apps/web/src/transactions/New.tsx', previous_filename: 'apps/web/src/transactions/TransactionDetailPage.tsx' }], { root: ROOT });
  assert.equal(sel.all, true); // the old name is gone from the tree: unmapped
});

test('paths that e2e never read keep the old answer: none (API, tools)', () => {
  assert.deepEqual(selectE2e(files('apps/api/src/x.ts', 'tools/req-check/index.mjs'), { root: ROOT }), { run: false, all: false, specs: [] });
});

// A throw-away tree: the edge cases of the specs' own footprints.
function tree(spec) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-select-'));
  const put = (rel, body) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), body); };
  put('apps/web/e2e/screens.json', JSON.stringify({
    shell: ['apps/web/src/main.tsx'],
    areas: { a: { routes: ['/a'], entries: ['apps/web/src/accounts/A.tsx'] }, b: { routes: ['/b'], entries: ['apps/web/src/auth/B.tsx'] } },
  }));
  put('apps/web/src/main.tsx', 'import "./import/app.css";\n');
  put('apps/web/src/import/app.css', '');
  put('apps/web/src/accounts/A.tsx', 'import { x } from "./deep/x.ts";\nimport "./a.css";\n');
  put('apps/web/src/accounts/deep/x.ts', '');
  put('apps/web/src/accounts/a.css', '');
  put('apps/web/src/auth/B.tsx', 'import { y } from "../import/y.ts";\n');
  put('apps/web/src/import/y.ts', '');
  put('apps/web/src/import/orphan.ts', '');
  put('apps/web/e2e/one.spec.ts', 'await p.goto("/#/a/1");\n');
  put('apps/web/e2e/two.spec.ts', 'await p.goto(`/#/b/${id}`);\n');
  put('apps/web/e2e/dyn.spec.ts', 'await p.goto(`/#${somewhere}`);\n');
  put('apps/web/e2e/unk.spec.ts', 'await p.goto("/#/nowhere");\n');
  put('apps/web/e2e/help.ts', 'export const h = (p) => p.goto("/#/b");\n');
  put('apps/web/e2e/viahelp.spec.ts', 'import { h } from "./help.ts";\n');
  for (const [rel, body] of Object.entries(spec ?? {})) put(rel, body);
  return dir;
}

test('footprints: routes, helper imports, dynamic and unknown routes (wide specs run on any mapped change)', () => {
  const root = tree();
  const sel = (f) => selectE2e(files(f), { root });
  assert.deepEqual(sel('apps/web/src/accounts/deep/x.ts'), { run: true, all: false, specs: ['ds06-a11y-v2.spec.ts', 'dyn.spec.ts', 'one.spec.ts', 'unk.spec.ts'] });
  assert.deepEqual(sel('apps/web/src/import/y.ts'), { run: true, all: false, specs: ['ds06-a11y-v2.spec.ts', 'dyn.spec.ts', 'two.spec.ts', 'unk.spec.ts', 'viahelp.spec.ts'] });
  assert.equal(sel('apps/web/src/accounts/a.css').specs.includes('one.spec.ts'), true);
  assert.equal(sel('apps/web/src/import/app.css').all, true); // shell
  assert.equal(sel('apps/web/src/import/orphan.ts').all, true); // reachable from no screen: unmapped
});

test('a missing or broken screens.json selects all', () => {
  const root = tree({ 'apps/web/e2e/screens.json': '{not json' });
  assert.equal(selectE2e(files('apps/web/src/accounts/A.tsx'), { root }).all, true);
  fs.rmSync(path.join(root, 'apps/web/e2e/screens.json'));
  assert.equal(selectE2e(files('apps/web/src/accounts/A.tsx'), { root }).all, true);
});

test('a spec file name that could be read as an option is never passed on: all', () => {
  const root = tree({ 'apps/web/e2e/--x.spec.ts': 'await p.goto("/#/a");\n' });
  assert.equal(selectE2e(files('apps/web/src/accounts/A.tsx'), { root }).all, true);
});

test('a changed spec whose name could be read as an option is not passed on: all', () => {
  const root = tree({ 'apps/web/e2e/-x.spec.ts': '' });
  assert.equal(selectE2e(files(`${E2E}-x.spec.ts`), { root }).all, true);
});

test('importsOf finds static, side-effect, re-export and dynamic imports, and ignores packages', () => {
  const src = 'import a from "./a.ts";\nimport "./b.css";\nexport * from "../c.ts";\nconst d = import("./d.tsx");\nimport p from "@willowsum/ui";\n';
  assert.deepEqual(importsOf(src), ['./a.ts', './b.css', '../c.ts', './d.tsx']);
});

test('the real specs: every spec has a footprint and the selection of the PR job is one decision with jobsToRun', () => {
  // The #1542 files alone (a money entry screen, owner 2026-12-23): both say run.
  const f = files('apps/web/src/transactions/TransactionDetailPage.tsx');
  assert.equal(jobsToRun(f).e2e, true);
  assert.equal(selectE2e(f, { root: ROOT }).run, true);
});

test('domain-kernel and an unknown workspace package select every spec (fail safe); api-contract alone none', () => {
  for (const f of ['packages/domain-kernel/src/index.ts', 'packages/new-package/src/x.ts']) {
    assert.equal(selectE2e(files(f), { root: ROOT }).all, true, f);
  }
  assert.equal(selectE2e(files('packages/api-contract/src/index.ts'), { root: ROOT }).run, false);
});
