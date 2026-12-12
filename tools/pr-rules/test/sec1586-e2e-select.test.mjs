// NFR-07@PoC, security review #1586: the selection fails closed (guards that no test of the PR kills).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { selectE2e } from '../lib/e2e-select.mjs';

const files = (...names) => names.map((filename) => ({ filename, status: 'modified' }));

function tree(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec1586-'));
  const put = (rel, body) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), body); };
  put('apps/web/e2e/screens.json', JSON.stringify({
    shell: ['apps/web/src/main.tsx'],
    areas: { a: { routes: ['/a'], entries: ['apps/web/src/a/A.tsx'] }, b: { routes: ['/b'], entries: ['apps/web/src/b/B.tsx'] } },
  }));
  put('apps/web/src/main.tsx', '');
  put('apps/web/src/a/A.tsx', '');
  put('apps/web/src/b/B.tsx', '');
  put('apps/web/e2e/onlya.spec.ts', 'await p.goto("/#/a");\n');
  for (const [rel, body] of Object.entries(extra)) put(rel, body);
  return dir;
}

test('security review #1586: a truncated file list selects all even when the visible files map to one area', () => {
  const root = tree();
  assert.equal(selectE2e(files('apps/web/src/a/A.tsx'), { root }).all, false); // the same list, not truncated: narrow
  assert.deepEqual(selectE2e(files('apps/web/src/a/A.tsx'), { root, truncated: true }), { run: true, all: true, specs: [] });
});

test('security review #1586: a spec with one known and one unknown goto runs on a change of another area', () => {
  const root = tree({ 'apps/web/e2e/mixed.spec.ts': 'await p.goto("/#/a");\nawait p.goto("/#/nowhere");\n' });
  assert.deepEqual(selectE2e(files('apps/web/src/b/B.tsx'), { root }).specs, ['mixed.spec.ts']);
});

test('security review #1586: a spec that opens the root and reaches an area later runs on a change of another area', () => {
  const root = tree({ 'apps/web/e2e/fromroot.spec.ts': 'await p.goto("/");\nawait expect(p).toHaveURL(/#\\/a/);\nconst u = "#/a";\n' });
  assert.deepEqual(selectE2e(files('apps/web/src/b/B.tsx'), { root }).specs, ['fromroot.spec.ts']);
});

test('security review #1586: every workspace package the web app imports selects every spec (domain-kernel, api-contract)', () => {
  const root = tree();
  for (const f of ['packages/domain-kernel/src/index.ts', 'packages/api-contract/src/index.ts']) {
    assert.equal(selectE2e(files(f), { root }).all, true, f);
    assert.equal(selectE2e(files('apps/web/src/a/A.tsx', f), { root }).all, true, f); // a mixed PR is not narrowed either
  }
  assert.equal(selectE2e(files('packages/domain-kernel/src/money.test.ts'), { root }).run, false); // a unit test of a package: none
});
