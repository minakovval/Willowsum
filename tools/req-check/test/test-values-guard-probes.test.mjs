import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { collectTestValues, TEST_VALUE_BASELINE_PATH } from '../lib/test-values.mjs';
import { main } from '../index.mjs';

const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd, stdio: 'pipe', encoding: 'utf8' });
const lit = 'expect(a).toBe("12px");\n';
function repo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-probe-'));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  git(root, 'init', '-q'); git(root, 'add', '.'); git(root, 'commit', '-qm', 'base'); git(root, 'tag', 'base');
  return root;
}
const put = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
const check = (root, logs = []) => main(['--check-test-value-baseline', 'base', '--root', root], (l) => logs.push(l));

test('B1 criterion «запобіжник у CI з базовим списком» (security review #2041): a spec cleaned and dropped from the list on the base cannot regain literals', () => {
  const spec = 'apps/web/e2e/old.spec.ts';
  const root = repo({ [spec]: 'expect(a).toBe(x);\n', [TEST_VALUE_BASELINE_PATH]: '# h\n' });
  try {
    put(root, spec, lit + lit);
    put(root, TEST_VALUE_BASELINE_PATH, `# h\n${spec}|2\n`);
    assert.equal(check(root), 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('B1: the list only shrinks against the base (security review #2041) — a listed file cannot raise its count, and a rename does not carry the allowance', () => {
  const a = 'apps/web/src/a.test.tsx';
  const b = 'apps/web/src/b.test.tsx';
  const root = repo({ [a]: lit, [TEST_VALUE_BASELINE_PATH]: `# h\n${a}|1\n` });
  try {
    put(root, a, lit + lit);
    put(root, TEST_VALUE_BASELINE_PATH, `# h\n${a}|2\n`);
    assert.equal(check(root), 1, 'raise');
    fs.rmSync(path.join(root, a));
    put(root, b, lit);
    put(root, TEST_VALUE_BASELINE_PATH, `# h\n${b}|1\n`);
    assert.equal(check(root), 1, 'rename');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('B1 criterion «значення лишаються лише в знімку токенів і тестах контрасту» (security review #2041): only apps/web/e2e/contrast-check.spec.ts is exempt, not a look-alike', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-probe-'));
  try {
    for (const f of ['apps/web/e2e/contrast-check.spec.ts', 'apps/web/e2e/x-contrast-check.spec.ts', 'apps/web/e2e/flows/contrast-check.spec.ts', 'apps/web/e2e/contrast-check2.spec.ts', 'apps/web/e2e/contrast.spec.ts'])
      put(root, f, lit);
    assert.deepEqual([...collectTestValues(root).keys()].sort(), [
      'apps/web/e2e/contrast-check2.spec.ts', 'apps/web/e2e/contrast.spec.ts', 'apps/web/e2e/flows/contrast-check.spec.ts', 'apps/web/e2e/x-contrast-check.spec.ts',
    ]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('B1 part 5 criterion «запобіжник охоплює й Playwright-специ» (security review #2041): a list line for an uncounted file with literals on the base (e2e helper) is rejected', () => {
  const h = 'apps/web/e2e/helper.ts';
  const root = repo({ [h]: lit, [TEST_VALUE_BASELINE_PATH]: '# h\n' });
  try {
    put(root, TEST_VALUE_BASELINE_PATH, `# h\n${h}|1\n`);
    assert.equal(check(root), 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('B1 part 5 criterion «запобіжник охоплює й Playwright-специ» (security review #2041): the base-literal allowance holds only for roots the guard on the base did not cover — a covered file with literals on a red base but no line there stays out', () => {
  const a = 'apps/web/src/a.test.tsx';
  const root = repo({ [a]: lit, [TEST_VALUE_BASELINE_PATH]: '# h\n', 'tools/req-check/lib/test-values.mjs': "export const TEST_ROOTS = ['packages/ui/src', 'apps/web/src'];\n" });
  try {
    put(root, TEST_VALUE_BASELINE_PATH, `# h\n${a}|1\n`);
    assert.equal(check(root), 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
