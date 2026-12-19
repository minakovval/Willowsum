// Release ds, row B1 (docs/plans/release-ds.md): tests check token roles, not literal hex and px; the CI guard
// --check-test-value-baseline and its «file|count» list that only shrinks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { main } from '../index.mjs';
import {
  testValues,
  collectTestValues,
  compareWithBaseline,
  grownCounts,
  literalsAt,
  parseTestValueBaseline,
  renderTestValueBaseline,
  TEST_VALUE_BASELINE_PATH,
} from '../lib/test-values.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../..');
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd, stdio: 'pipe', encoding: 'utf8' });

function tmpRoot(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'test-values-'));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
}

test('B1 criterion «кодмод тестів, що перевіряють конкретні hex і px»: hex and px asserted on code lines are counted', () => {
  const text = [
    'expect(light("brand")).toBe("#0b2545");',
    'expect(css).toMatch(/border:\\s*1px solid var\\(--ws-line\\)/);',
    'expect(style.width).toBe("44 px"); expect(c).toBe("#FFF");',
  ].join('\n');
  assert.deepEqual(testValues(text), [
    { line: 1, value: '#0B2545' },
    { line: 2, value: '1 px' },
    { line: 3, value: '44 px' },
    { line: 3, value: '#FFF' },
  ]);
});

test('B1: a test title, a comment, a screen width and 0 px are not assertions of a design value', () => {
  const text = [
    'it("CMP-02@poc AC7: the field is 40 px with a 1 px border of #7B8494", () => {',
    '  // 3 * 64 - 12 = 180 px with the tokens',
    '  /* 2 px strips */',
    '   * a 44 px target',
    '  window.matchMedia("(min-width: 1280px)"); expect(m).toBe("0px"); // was 8 px',
    '  fetch("https://example.invalid/", "#123456");',
    '});',
    'describe(',
    '  `GRID-00 at 1024 px and 16 px`,',
    '  () => {});',
    'it.skipIf(x)("a 12 px gap", () => expect(gap).toBe("var(--ws-space-3)"));',
  ].join('\n');
  assert.deepEqual(testValues(text), [{ line: 6, value: '#123456' }]);
});

test('B1 (review #2029): an rgb() or rgba() colour asserted on a code line is counted, a CSS function without a number is not', () => {
  const text = [
    'expect(disc.style.backgroundColor).toBe("rgb(149, 159, 254)");',
    'expect(scrim).toBe("rgba(11, 37, 69, 0.36)"); expect(x).toBe("rgba( 0,0,0,0.5)");',
    'expect(c).toMatch(/^rgba\\(.+\\)$/); expect(v).toBe(`rgb(${rgb})`); expect(w).toBe("rgb(var(--ws-x))");',
    'it("a title with rgb(1, 2, 3)", () => {}); // rgb(4, 5, 6)',
  ].join('\n');
  assert.deepEqual(testValues(text), [
    { line: 1, value: 'rgb(149,159,254)' },
    { line: 2, value: 'rgba(11,37,69,0.36)' },
    { line: 2, value: 'rgba(0,0,0,0.5)' },
  ]);
});

test('B1 (review #2029): a string in RegExp.prototype.test(…) or another call after a dot is code, not a test title', () => {
  const text = [
    'expect(/a/.test("#B23A3A")).toBe(true);',
    'expect(re.test(`12px`)).toBe(false); suite.it("#0B2545");',
    'test("a title with #FFFFFF", () => {}); it.each(rows)("the 4 px row", () => {});',
  ].join('\n');
  assert.deepEqual(testValues(text), [
    { line: 1, value: '#B23A3A' },
    { line: 2, value: '12 px' },
    { line: 2, value: '#0B2545' },
    { line: 3, value: '4 px' },
  ]);
});

test('B1 criterion «значення лишаються лише в знімку токенів і тестах контрасту»: those two tests are not checked, other folders and non-tests neither', () => {
  const lit = 'expect(c).toBe("#123456");\n';
  const root = tmpRoot({
    'packages/ui/src/tokens/tokens.test.ts': lit,
    'packages/ui/src/tokens/contrast.test.ts': lit,
    'packages/ui/src/tokens/ds06.test.ts': lit,
    'packages/ui/src/button/Button.tsx': lit,
    'apps/web/src/shell.test.tsx': lit + lit,
    'apps/web/src/node_modules/x/a.test.ts': lit,
    'apps/api/src/a.test.ts': lit,
  });
  try {
    const found = collectTestValues(root);
    assert.deepEqual([...found.keys()].sort(), ['apps/web/src/shell.test.tsx', 'packages/ui/src/tokens/ds06.test.ts']);
    assert.equal(renderTestValueBaseline(found).split('\n').filter((l) => l && !l.startsWith('#')).join(';'), 'apps/web/src/shell.test.tsx|2;packages/ui/src/tokens/ds06.test.ts|1');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('B1 criterion «запобіжник у CI з базовим списком»: a grown count, a new file and an unused allowance are errors', () => {
  const found = new Map([
    ['a.test.ts', [{ line: 3, value: '#FFFFFF' }, { line: 9, value: '4 px' }]],
    ['b.test.ts', [{ line: 1, value: '2 px' }]],
    ['c.test.ts', [{ line: 1, value: '2 px' }]],
  ]);
  const errors = compareWithBaseline(new Map([['a.test.ts', 1], ['b.test.ts', 1], ['d.test.ts', 2]]), found);
  assert.equal(errors.length, 3);
  assert.match(errors[0], /^a\.test\.ts: 2 hex\/px\/rgb literals, the baseline allows 1;.*lines: 3 #FFFFFF, 9 4 px$/);
  assert.match(errors[1], /^c\.test\.ts: 1 hex\/px\/rgb literals, the baseline allows 0/);
  assert.match(errors[2], /«d\.test\.ts\|2» allows more than the file holds \(0\); lower it/);
  assert.deepEqual(compareWithBaseline(new Map([['a.test.ts', 2], ['b.test.ts', 1], ['c.test.ts', 1]]), found), []);
});

test('B1: the list only shrinks against the base — a raised count or a new file grows it', () => {
  const base = parseTestValueBaseline('# header\na.test.ts|3\nb.test.ts|1\n');
  assert.deepEqual(grownCounts(base, parseTestValueBaseline('a.test.ts|2\n')), []);
  assert.deepEqual(grownCounts(base, parseTestValueBaseline('a.test.ts|4\nb.test.ts|1\nc.test.ts|1\n')), [
    { file: 'a.test.ts', was: 3, now: 4 },
    { file: 'c.test.ts', was: 0, now: 1 },
  ]);
  assert.throws(() => parseTestValueBaseline('a.test.ts\n'), /is not «file\|count»/);
});

test('B1 criterion «запобіжник у CI з базовим списком»: --check-test-value-baseline fails on growth against the base and on a new literal (the CI step)', () => {
  const t = 'apps/web/src/a.test.tsx';
  const root = tmpRoot({ [t]: 'expect(a).toBe("#111111");\nexpect(b).toBe("2px");\n', [TEST_VALUE_BASELINE_PATH]: `# h\n${t}|2\n` });
  const logs = [];
  const check = (base = 'base') => main(['--check-test-value-baseline', base, '--root', root], (l) => logs.push(l));
  try {
    git(root, 'init', '-q');
    assert.equal(check('HEAD'), 1, 'an unknown base fails closed');
    assert.ok(logs.some((l) => l.includes('HEAD is not a commit here')));
    git(root, 'add', '.');
    git(root, 'commit', '-qm', 'base');
    git(root, 'tag', 'base');
    assert.equal(check(), 0, 'the base itself passes');
    fs.appendFileSync(path.join(root, t), 'expect(c).toBe("#222222");\n');
    assert.equal(check(), 1, 'a new literal in a listed test fails');
    assert.ok(logs.some((l) => l.includes(`${t}: 3 hex/px/rgb literals, the baseline allows 2`)));
    fs.writeFileSync(path.join(root, TEST_VALUE_BASELINE_PATH), `# h\n${t}|3\n`);
    assert.equal(check(), 1, 'raising the count in the list fails against the base');
    assert.ok(logs.some((l) => l.includes(`«${t}|3» allows more than base (2)`)));
    fs.writeFileSync(path.join(root, t), 'expect(a).toBe("var(--ws-ink)");\nexpect(b).toBe("2px");\n');
    assert.equal(check(), 1, 'a converted test with the old count in the list fails: lower it');
    assert.equal(main(['--update-test-value-baseline', '--root', root], () => {}), 0);
    assert.equal(fs.readFileSync(path.join(root, TEST_VALUE_BASELINE_PATH), 'utf8').split('\n').filter((l) => l && !l.startsWith('#')).join(), `${t}|1`);
    assert.equal(check(), 0, 'a shorter list passes');
    // Review #2029, item 1: an rgb() colour and a string in RegExp.prototype.test(…) in a new test fail the CI step.
    const probe = path.join(root, 'packages/ui/src/zz-probe.test.ts');
    fs.mkdirSync(path.dirname(probe), { recursive: true });
    fs.writeFileSync(probe, 'expect(c).toBe("rgb(178, 58, 58)"); expect(/a/.test("#B23A3A")).toBe(true);\n');
    assert.equal(check(), 1, 'an rgb() literal and a .test("#…") string are counted by the CI step');
    assert.ok(logs.some((l) => l.includes('packages/ui/src/zz-probe.test.ts: 2 hex/px/rgb literals, the baseline allows 0')));
    fs.rmSync(probe);
    assert.equal(check(), 0, 'without the probe the list passes again');
    fs.writeFileSync(path.join(root, 'apps/web/src/x.test.ts'), 'expect(x).toBe("#333");\n');
    assert.equal(main(['--update-test-value-baseline', '--root', root], () => {}), 0);
    assert.equal(check(), 1, '--update-test-value-baseline cannot absorb a new file: the base does not have it');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('B1 part 5 criterion «запобіжник охоплює й Playwright-специ apps/web/e2e/*.spec.ts»: specs are counted, contrast-check.spec.ts and e2e helpers are not', () => {
  const lit = 'expect(m.radius).toBe("12px");\n';
  const root = tmpRoot({
    'apps/web/e2e/card.spec.ts': lit + lit,
    'apps/web/e2e/contrast-check.spec.ts': lit,
    'apps/web/e2e/fixtures.ts': lit,
    'apps/web/e2e/flows/deep.spec.ts': lit,
    'apps/web/e2e/card.test.ts': lit,
  });
  try {
    const found = collectTestValues(root);
    assert.deepEqual([...found.keys()].sort(), ['apps/web/e2e/card.spec.ts', 'apps/web/e2e/flows/deep.spec.ts']);
    assert.deepEqual(found.get('apps/web/e2e/card.spec.ts'), [{ line: 1, value: '12 px' }, { line: 2, value: '12 px' }]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('B1 part 5 criterion «запобіжник охоплює й Playwright-специ»: a file the base list does not name enters with at most the literals it held on the base', () => {
  const spec = 'apps/web/e2e/card.spec.ts';
  const unit = 'apps/web/src/a.test.tsx';
  const lit = 'expect(a).toBe("12px");\n';
  const root = tmpRoot({ [spec]: lit + lit, [unit]: 'expect(a).toBe("var(--ws-ink)");\n', [TEST_VALUE_BASELINE_PATH]: '# h\n' });
  const logs = [];
  const check = () => main(['--check-test-value-baseline', 'base', '--root', root], (l) => logs.push(l));
  const list = (text) => fs.writeFileSync(path.join(root, TEST_VALUE_BASELINE_PATH), `# h\n${text}`);
  try {
    // The base: the spec holds 2 literals and the list (of a guard that did not cover it yet) does not name it.
    git(root, 'init', '-q');
    git(root, 'add', '.');
    git(root, 'commit', '-qm', 'base');
    git(root, 'tag', 'base');
    assert.equal(literalsAt(root, 'base', spec), 2);
    assert.equal(literalsAt(root, 'base', 'apps/web/e2e/new.spec.ts'), 0, 'a file not on the base held nothing');
    list(`${spec}|2\n`);
    assert.equal(check(), 0, 'the newly covered spec enters the list with what it held on the base');
    list(`${spec}|1\n`);
    fs.writeFileSync(path.join(root, spec), lit);
    assert.equal(check(), 0, 'and then only shrinks');
    list(`${spec}|3\n`);
    fs.writeFileSync(path.join(root, spec), lit + lit + lit);
    assert.equal(check(), 1, 'more than it held on the base fails');
    assert.ok(logs.some((l) => l.includes(`«${spec}|3» allows more than base (2)`)));
    fs.writeFileSync(path.join(root, spec), lit + lit);
    fs.writeFileSync(path.join(root, 'apps/web/e2e/new.spec.ts'), lit);
    fs.writeFileSync(path.join(root, unit), lit);
    list(`${spec}|2\napps/web/e2e/new.spec.ts|1\n${unit}|1\n`);
    assert.equal(check(), 1, 'a new spec and a literal added to a file the base held clean both fail');
    assert.ok(logs.some((l) => l.includes('«apps/web/e2e/new.spec.ts|1» allows more than base (0)')));
    assert.ok(logs.some((l) => l.includes(`«${unit}|1» allows more than base (0)`)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('B1: the repository list is sorted, in «file|count» form and matches the tests of packages/ui and apps/web (with e2e)', () => {
  const text = fs.readFileSync(path.join(ROOT, TEST_VALUE_BASELINE_PATH), 'utf8');
  const lines = text.split('\n').filter((l) => l && !l.startsWith('#'));
  assert.deepEqual(lines, [...new Set(lines)].sort());
  for (const l of lines) assert.match(l, /^(?:(?:packages\/ui|apps\/web)\/src\/[^|]+\.test\.tsx?|apps\/web\/e2e\/[^|]+\.spec\.ts)\|[1-9]\d*$/u);
  assert.deepEqual(compareWithBaseline(parseTestValueBaseline(text), collectTestValues(ROOT)), []);
});
