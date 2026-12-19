// Release ds, row B1 (docs/plans/release-ds.md): a test checks a design value by its token role
// (`var(--ws-brand)`, `colors.brand`), not by the literal hex colour or px size; the literal values live only in the
// token snapshot test and the contrast tests (EXEMPT). The tests of packages/ui and apps/web (the Playwright specs of
// apps/web/e2e since part 5) that still hold literals when the guard came in are listed in tools/req-check/test-value-baseline.txt, one line «file|count» per file. The
// list only shrinks: `--check-test-value-baseline <base>` fails when a file holds more literals than its line allows,
// when a file not in the list holds any, when a line allows more than the file holds (lower it: the shrink is recorded),
// and when the list allows more than the list on <base> (a grown count or a new file). A file the list on <base> does
// not name is allowed on <base> only the literals it held there: so a folder the guard starts to cover (apps/web/e2e)
// enters the list with what it had, and a new file, or a file the guard already covered, still enters with 0.
//
// What is counted: the values of `lineValues` (check 8 «tokens»: `#RGB`, `#RRGGBB`, `#RRGGBBAA`, `N px`, `Npx`; screen
// widths left out) on the code lines of a test, and not `0 px`; also an `rgb(`/`rgba(` colour with a number inside
// (jsdom returns computed colours in that form). Not counted: the title of `it`, `test`, `describe` (it
// quotes the criterion, «44 px» in a criterion's name is not an assertion), whole-line comments (`//`, `/*`, `*`) and a
// trailing ` // ` comment. A call after a dot (`RegExp.prototype.test("…")`, `x.it(…)`) is code, not a title.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { lineValues } from './checks/tokens.mjs';

/** Folders and the test files checked in each: unit tests (`*.test.ts`, `*.test.tsx`) and Playwright specs. */
export const TEST_ROOTS = [
  { dir: 'packages/ui/src', name: /\.test\.tsx?$/ },
  { dir: 'apps/web/src', name: /\.test\.tsx?$/ },
  { dir: 'apps/web/e2e', name: /\.spec\.ts$/ },
];
/** Tests where literal values belong: the token snapshot, the contrast pairs and the contrast checker's own page. */
export const EXEMPT = [
  'packages/ui/src/tokens/tokens.test.ts',
  'packages/ui/src/tokens/contrast.test.ts',
  'apps/web/e2e/contrast-check.spec.ts',
];
export const TEST_VALUE_BASELINE_PATH = 'tools/req-check/test-value-baseline.txt';

export const BASELINE_HEADER = [
  '# Tests that assert literal hex or rgb() colours or px sizes when the req-check guard came in (release ds, row B1).',
  '# One line per file «file|count». The list only shrinks: check the token role instead of the value, then lower',
  '# the count or remove the line; never raise a count or add a file',
  '# (CI: node tools/req-check/index.mjs --check-test-value-baseline origin/main).',
  '# Regenerate after removing values: node tools/req-check/index.mjs --update-test-value-baseline',
];

const TITLE_RE = /(?<![.\w$])(?:it|test|describe)(?:\.(?:only|skip|todo|concurrent|sequential|fails|(?:skipIf|runIf)\([^)]*\)))*\(\s*(["'`])((?:\\[\s\S]|(?!\1)[^\\])*)\1/g;

/** An `rgb(`/`rgba(` colour literal with a number inside: the value up to its closing parenthesis. */
const RGB_RE = /\brgba?\(\s*\d[^)]*\)/g;

/** The text with test titles blanked (newlines kept, so line numbers stay). */
export function blankTitles(text) {
  return text.replace(TITLE_RE, (m, q, body) => m.slice(0, m.length - body.length - 1).concat(body.replace(/[^\n]/g, ' '), q));
}

/** A line without its comment: '' for a whole-line comment, the code before a trailing ` // `. */
export function codeOf(line) {
  const t = line.trim();
  if (t.startsWith('//') || t.startsWith('/*') || t.startsWith('*')) return '';
  const at = line.search(/\s\/\/\s/);
  return at === -1 ? line : line.slice(0, at);
}

/** [{line, value}] of the literal values a test file asserts. */
export function testValues(text) {
  const out = [];
  blankTitles(text)
    .split('\n')
    .forEach((l, i) => {
      const code = codeOf(l);
      for (const v of lineValues(code)) if (v.value !== '0 px') out.push({ line: i + 1, value: v.value });
      for (const m of code.matchAll(RGB_RE)) out.push({ line: i + 1, value: m[0].replace(/\s+/g, '') });
    });
  return out;
}

function walk(dir, name, out) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, name, out);
    else if (name.test(e.name)) out.push(full);
  }
  return out;
}

/** Map «repository-relative file» → [{line, value}] for every checked test with at least one literal. */
export function collectTestValues(root) {
  const found = new Map();
  for (const { dir, name } of TEST_ROOTS) {
    for (const full of walk(path.join(root, dir), name, [])) {
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (EXEMPT.includes(rel)) continue;
      const values = testValues(fs.readFileSync(full, 'utf8'));
      if (values.length) found.set(rel, values);
    }
  }
  return found;
}

/** Map file → allowed count from the baseline text (comments and blank lines skipped). */
export function parseTestValueBaseline(text) {
  const map = new Map();
  for (const raw of text.split('\n')) {
    const l = raw.trim();
    if (!l || l.startsWith('#')) continue;
    const m = /^(.+)\|(\d+)$/.exec(l);
    if (!m) throw new Error(`${TEST_VALUE_BASELINE_PATH}: line «${l}» is not «file|count»`);
    map.set(m[1], Number(m[2]));
  }
  return map;
}

/** The baseline text for the found values: sorted «file|count» lines under the header. */
export function renderTestValueBaseline(found) {
  const lines = [...found].map(([f, v]) => `${f}|${v.length}`).sort();
  return `${[...BASELINE_HEADER, ...lines].join('\n')}\n`;
}

/** Files whose count in `head` is above the count in `base` (a file missing from `base` allows 0). */
export function grownCounts(base, head) {
  return [...head]
    .filter(([f, n]) => n > (base.get(f) ?? 0))
    .map(([file, now]) => ({ file, was: base.get(file) ?? 0, now }))
    .sort((a, b) => a.file.localeCompare(b.file));
}

/** Messages for the working tree against its baseline: more literals than allowed, and allowances not used. */
export function compareWithBaseline(allowed, found) {
  const errors = [];
  for (const { file, was, now } of grownCounts(allowed, new Map([...found].map(([f, v]) => [f, v.length])))) {
    const where = found.get(file).map((v) => `${v.line} ${v.value}`).join(', ');
    errors.push(`${file}: ${now} hex/px/rgb literals, the baseline allows ${was}; check the token role instead (\`var(--ws-…)\`, \`colors.<role>\`) — lines: ${where}`);
  }
  for (const [file, n] of [...allowed].sort()) {
    const now = found.get(file)?.length ?? 0;
    if (now < n) errors.push(`${TEST_VALUE_BASELINE_PATH}: «${file}|${n}» allows more than the file holds (${now}); lower it (node tools/req-check/index.mjs --update-test-value-baseline)`);
  }
  return errors;
}

/** The literals `file` held on commit `base`; 0 when the file is not there. */
export function literalsAt(root, base, file) {
  try {
    const text = execFileSync('git', ['-C', root, 'show', `${base}:${file}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return testValues(text).length;
  } catch {
    return 0;
  }
}

function rootOf(argv) {
  return argv.includes('--root') ? path.resolve(argv[argv.indexOf('--root') + 1]) : process.cwd();
}

/**
 * `--check-test-value-baseline [base]` (CI) and `--update-test-value-baseline`. Exit 1 on any message of
 * `compareWithBaseline` or a count above the list on <base>; an unknown base fails closed; a base without the list
 * (the PR that brings the guard in) compares the tree only.
 */
export function testValuesMain(argv, log) {
  const root = rootOf(argv);
  const file = path.join(root, TEST_VALUE_BASELINE_PATH);
  const found = collectTestValues(root);
  if (argv.includes('--update-test-value-baseline')) {
    fs.writeFileSync(file, renderTestValueBaseline(found));
    log(`req-check: test value baseline written (${found.size} files); --check-test-value-baseline fails if a count grew against the base`);
    return 0;
  }
  const at = argv.indexOf('--check-test-value-baseline');
  const base = argv[at + 1] && !argv[at + 1].startsWith('--') ? argv[at + 1] : 'origin/main';
  const head = fs.existsSync(file) ? parseTestValueBaseline(fs.readFileSync(file, 'utf8')) : new Map();
  const errors = compareWithBaseline(head, found);
  let baseText = null;
  try {
    execFileSync('git', ['-C', root, 'rev-parse', '--verify', '--quiet', `${base}^{commit}`], { stdio: 'ignore' });
  } catch {
    errors.push(`${base} is not a commit here (fetch the base branch: fetch-depth 0); the test value baseline cannot be compared`);
  }
  if (!errors.some((m) => m.startsWith(`${base} is not a commit`))) {
    try {
      baseText = execFileSync('git', ['-C', root, 'show', `${base}:${TEST_VALUE_BASELINE_PATH}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      log(`req-check: ${TEST_VALUE_BASELINE_PATH} is not on ${base}; the list starts here with ${head.size} files.`);
    }
  }
  if (baseText !== null) {
    const allowedOnBase = parseTestValueBaseline(baseText);
    // Only a folder the guard on <base> did not cover yet enters with its literals on <base>; a covered file enters with 0.
    let baseGuard = '';
    try {
      baseGuard = execFileSync('git', ['-C', root, 'show', `${base}:tools/req-check/lib/test-values.mjs`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {}
    const coveredOnBase = (f) => TEST_ROOTS.some(({ dir }) => f.startsWith(`${dir}/`) && baseGuard.includes(`'${dir}'`));
    for (const f of head.keys()) if (!allowedOnBase.has(f) && !coveredOnBase(f)) allowedOnBase.set(f, literalsAt(root, base, f));
    for (const g of grownCounts(allowedOnBase, head)) {
      errors.push(`${TEST_VALUE_BASELINE_PATH}: «${g.file}|${g.now}» allows more than ${base} (${g.was}); the list only shrinks — check the token role instead`);
    }
  }
  errors.forEach((m) => log(`error: ${m}`));
  const total = [...head.values()].reduce((a, b) => a + b, 0);
  log(`req-check: test value baseline ${head.size} files, ${total} literals; ${errors.length} errors.`);
  return errors.length ? 1 : 0;
}
