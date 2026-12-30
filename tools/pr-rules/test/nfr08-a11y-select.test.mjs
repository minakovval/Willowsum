// NFR-08@ds and DS-14@ds, owner decision 2026-12-30: a PR that changes product code of apps/web/src or packages/ui/src
// runs the accessibility spec, added to what is already selected, so a violation blocks the merge.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { E2E_A11Y_FROM, jobsToRun } from '../lib/ci-paths.mjs';
import { selectE2e } from '../lib/e2e-select.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const SPEC = 'ds06-a11y-v2.spec.ts';
const files = (...names) => names.map((filename) => ({ filename, status: 'modified' }));
const sel = (...names) => selectE2e(files(...names), { root: ROOT });

test('the spec the selection names is in the tree', () => {
  assert.ok(fs.existsSync(`${ROOT}apps/web/e2e/${SPEC}`));
});

test('a product file of the web app or the UI library alone runs only the accessibility spec', () => {
  for (const f of ['apps/web/src/App.tsx', 'apps/web/src/pages/AppLayout.tsx', 'apps/web/src/app.css',
    'packages/ui/src/index.ts', 'packages/ui/src/styles/components.css']) {
    assert.deepEqual(sel(f), { run: true, all: false, specs: [SPEC] }, f);
    assert.equal(jobsToRun(files(f)).e2e, true, f);
  }
});

test('it is added to the specs of a changed screen, never widening them to all', () => {
  const f = 'apps/web/src/accounts/AccountsPage.tsx';
  const s = sel(f, 'packages/ui/src/index.ts');
  assert.equal(s.all, false);
  assert.ok(s.specs.includes(SPEC));
  assert.ok(s.specs.includes('new-account.spec.ts'));
  assert.ok(!s.specs.includes('fin03e-edit-transaction.spec.ts'));
  assert.ok(sel(f).specs.includes(SPEC));
});

test('a changed spec keeps itself and gets the accessibility spec beside it', () => {
  assert.deepEqual(sel('apps/web/e2e/auth.spec.ts', 'apps/web/src/App.tsx').specs, ['auth.spec.ts', SPEC]);
});

test('tests, documents, other packages and other folders of the two packages do not select it', () => {
  for (const f of ['apps/web/src/gallery.test.tsx', 'packages/ui/src/tooltip/Tooltip.test.tsx', 'apps/web/src/README.md',
    'packages/ui/src/test/setup.ts', 'packages/i18n/src/uk.ts', 'packages/api-contract/src/index.ts',
    'apps/web/public/robots.txt', 'docs/design/ux-guide.md']) {
    assert.ok(!sel(f).specs.includes(SPEC), f);
  }
  assert.equal(jobsToRun(files('packages/ui/src/tooltip/Tooltip.test.tsx')).e2e, false);
  assert.equal(jobsToRun(files('docs/design/ux-guide.md')).e2e, false);
});

test('engine files the product does not use yet still need no e2e', () => {
  const f = files('apps/api/src/modules/file-parsers/domain/engine/x.ts');
  assert.deepEqual(selectE2e(f, { root: ROOT, engineIdle: true }), { run: false, all: false, specs: [] });
  assert.equal(jobsToRun(f, { engineIdle: true }).e2e, false);
});

test('a renamed product file counts the old name too; a harness change still runs every spec', () => {
  const s = selectE2e([{ filename: 'docs/x.md', previous_filename: 'packages/ui/src/x.ts' }], { root: ROOT });
  assert.deepEqual(s.specs, [SPEC]);
  assert.equal(sel('apps/web/e2e/targets.ts', 'packages/ui/src/index.ts').all, true);
});

test('the daily check of main asks a PR for this run only when it was merged under the rule', () => {
  assert.equal(jobsToRun(files('packages/ui/src/index.ts'), { a11y: false }).e2e, false);
  assert.ok(Date.parse(E2E_A11Y_FROM) > Date.parse('2026-12-30T00:00:00Z'));
});

test('a deleted spec beside a UI file still runs every spec, as before the rule', () => {
  assert.equal(sel('apps/web/e2e/gone.spec.ts', 'packages/ui/src/index.ts').all, true);
});
