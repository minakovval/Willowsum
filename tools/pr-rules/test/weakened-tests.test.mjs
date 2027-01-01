// CICD-02@PoC item 2: CI warns (only warns) when a light PR weakens an existing test and does not say why.
// The markers are glued from parts, so the scan of disabled tests (cicd02-pipeline.test.mjs) does not see these fixtures.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { warnWeakenedTests, weakenedTests } from '../lib/weakened-tests.mjs';

const SKIP = `it.${'skip'}`;
const ONLY = `test.${'only'}`;
const ids = new Set(['BUD-03']);
const FILE = 'apps/web/src/a.test.ts';

/** A one-hunk patch as the API gives it (no headers). */
const patch = (...lines) => {
  const count = (sign) => lines.filter((l) => l.startsWith(sign) || l.startsWith(' ')).length;
  return [`@@ -1,${count('-')} +1,${count('+')} @@`, ...lines].join('\n');
};
const file = (filename, lines, extra = {}) => ({ filename, status: 'modified', additions: 1, deletions: 1, patch: patch(...lines), ...extra });
const check = (files, body = '', more = {}) => weakenedTests({ files, body, ids, ...more });

test('CICD-02@PoC item 2: a removed test file and a rename to a non-test name are reported', () => {
  assert.match(check([{ filename: FILE, status: 'removed' }])[0], /a\.test\.ts.*test file was removed/);
  const renamed = check([{ filename: 'apps/web/src/a.md', previous_filename: FILE, status: 'renamed', changes: 0 }]);
  assert.match(renamed[0], /renamed to a non-test name.*a\.md/);
  assert.deepEqual(check([{ filename: 'apps/web/src/b.test.ts', previous_filename: FILE, status: 'renamed', changes: 0 }]), []);
  assert.deepEqual(check([{ filename: 'apps/web/src/a.ts', status: 'removed' }]), []);
});

test('CICD-02@PoC item 2: added skip, only, todo, fixme are reported, also in a new test file', () => {
  for (const marker of [SKIP, ONLY, `it.${'todo'}`, `test.${'fixme'}`, `x${'it'}`]) {
    const [w] = check([file(FILE, [`+${marker}('a', () => {});`], { status: 'added' })]);
    assert.match(w, /1 added skip\/only\/todo/, marker);
  }
});

test('CICD-02@PoC item 2: a property, a word in a comment or a `fit(` call is not an added skip', () => {
  const harmless = ['+  act(() => ref.current!.skip(F2));', '+  rows.map((x) => x.skip ?? null);', '+  { ...only, ...other },', '+  plain(fit().querySelector(".ws-visually-hidden"));', '+  return fit(this) === 1;', `+  // it fails on that head; remove \`.fails\` with the patch`];
  assert.deepEqual(check([file(FILE, harmless)]), []);
  const real = [`+  test.describe.${'skip'}('a', () => {});`, `+  t.${'skip'}();`, `+    .${'only'}('a', () => {});`, `+describe.concurrent.${'only'}('a', f);`, `+  it.${'skipIf'}(x)('a', f);`, `+  test['${'skip'}']('a', f);`, `+  f${'it'}('a', f);`];
  assert.match(check([file(FILE, real)])[0], /7 added skip/);
});

test('CICD-02@PoC item 2: ordinary lines of a new test file and of other files are not reported', () => {
  assert.deepEqual(check([file(FILE, ["+it('a', () => {", '+  expect(a).toBe(1);', '+});'], { status: 'added' })]), []);
  assert.deepEqual(check([file('apps/web/src/a.ts', ['-  expect(a).toBe(1);', `+${SKIP}('a');`])]), []);
});

test('CICD-02@PoC item 2: removed or changed tests and assertions are reported with counts and at most 3 examples', () => {
  const [w] = check([file(FILE, ["-it('a', async () => {", '-  expect(a).toBe(1);', '-  expect(b).toBe(2);', '-  assert.equal(c, 3);', '-  assert(d);', '+  expect(a).toBe(2);'])]);
  assert.match(w, /1 removed or changed test, 4 removed or changed assertion/);
  assert.equal(w.split('«').length - 1, 3);
});

test('CICD-02@PoC item 2: a title-only change is not reported', () => {
  assert.deepEqual(check([file(FILE, ["-it('old title', () => {", "+it('new title', () => {"])]), []);
});

test('CICD-02@PoC item 2: a moved line is not reported, paired one to one, also across test files', () => {
  const from = file(FILE, ['-  expect(a).toBe(1);', "-  it('m', () => {"]);
  const to = file('apps/web/src/b.test.ts', ['+    expect(a).toBe(1);', "+    it('m', () => {"]);
  assert.deepEqual(check([from, to]), []);
  const twice = file(FILE, ['-  expect(a).toBe(1);', '-  expect(a).toBe(1);']);
  assert.match(check([twice, to])[0], /1 removed or changed assertion/);
  // Lines added outside test files do not pair.
  assert.match(check([from, file('apps/web/src/b.ts', ['+  expect(a).toBe(1);', "+  it('m', () => {"])])[0], /1 removed or changed assertion, 1 removed or changed test/);
  // A disabled test that only moved is not «added».
  assert.deepEqual(check([file(FILE, [`-  ${SKIP}('z');`]), file('apps/web/src/b.test.ts', [`+  ${SKIP}('z');`])]), []);
});

test('CICD-02@PoC item 2: each patch is checked by itself; what cannot be read is said once', () => {
  const noPatch = { filename: FILE, status: 'modified', additions: 900, deletions: 10 };
  assert.match(check([noPatch])[0], /a\.test\.ts.*could not be checked/);
  assert.match(check([file(FILE, [], { patch: 'not a diff' })])[0], /could not be checked/);
  assert.deepEqual(check([{ ...noPatch, filename: 'apps/web/src/a.ts' }]), []);
  assert.deepEqual(check([{ filename: FILE, status: 'renamed', previous_filename: 'x.test.ts', additions: 0, deletions: 0 }]), []);
  const cut = check([], '', { truncated: true });
  assert.equal(cut.length, 1);
  assert.match(cut[0], /file list.*could not be checked/i);
  // A broken patch does not hide the next file.
  const two = check([file(FILE, [], { patch: '@@ -1,5 +1,5 @@\n x' }), file('apps/web/src/b.test.ts', ['-  expect(a).toBe(1);'])]);
  assert.ok(two.some((w) => /b\.test\.ts: 1 removed/.test(w)), two.join('\n'));
});

test('CICD-02@PoC item 2: a «Змінені тести» line with an existing ID and a reason explains the change', () => {
  const files = [file(FILE, ['-  expect(a).toBe(1);'])];
  const line = 'Змінені тести: BUD-03 — критерій 2 тепер рахує інакше, число змінилось';
  assert.deepEqual(check(files, line), []);
  assert.deepEqual(check(files, `## How it was tested\n- **Змінені тести:** BUD-03@PoC v2 - a reason that is long enough\n`), []);
  for (const hidden of [`<!-- ${line} -->`, `\`\`\`\n${line}\n\`\`\``, `\`${line}\``, `    ${line}`]) {
    assert.equal(check(files, hidden).length, 1, hidden);
  }
});

test('CICD-02@PoC item 2: a malformed line gets a warning with the right format, and the files are still reported', () => {
  const files = [file(FILE, ['-  expect(a).toBe(1);'])];
  for (const bad of ['Змінені тести: BUD-03 — коротко', 'Змінені тести: XYZ-99 — довга причина, але такої вимоги немає', 'Змінені тести: бо так треба було зробити']) {
    const out = check(files, bad);
    assert.equal(out.length, 2, bad);
    assert.match(out[0], /Змінені тести: <ID вимоги> — <причина, щонайменше 20 символів>/, bad);
  }
});

test('CICD-02@PoC item 2: the output is capped in total and examples are shortened', () => {
  const files = Array.from({ length: 40 }, (_, i) => file(`apps/web/src/f${i}.test.ts`, [`-  expect(${i}).toBe(${'x'.repeat(500)});`]));
  const out = check(files);
  assert.equal(out.length, 10);
  assert.match(out[9], /31 more/);
  assert.ok(out.every((w) => w.length < 500));
});

test('CICD-02@PoC item 2: a warning or an exception never changes the exit code and never throws', () => {
  const said = [];
  const before = process.exitCode;
  const input = { files: [file(FILE, ['-  expect(a).toBe(1);'])], body: '', ids };
  warnWeakenedTests(input, { print: (w) => said.push(w) });
  assert.equal(said.length, 1);
  const boom = () => {
    throw new Error('boom ::error::x');
  };
  warnWeakenedTests(input, { print: (w) => said.push(w), check: boom });
  warnWeakenedTests(input, { print: boom });
  warnWeakenedTests(() => boom(), { print: (w) => said.push(w) });
  warnWeakenedTests(input, { print: () => {}, write: boom });
  assert.equal(process.exitCode, before);
});

const EVIL = '-  expect("%0A::error::pwn\r::error::x ##[error]y").toBe(1);';
const INDEX = new URL('../index.mjs', import.meta.url).pathname;
const BODY = 'Вид роботи: робота\nSP: 2 (P10 100 · P50 200 · P90 400 рядків)\n## Requirement\nx\n## Acceptance criteria covered\nx\n## How it was tested\n- [x] tests\n## Sensitive areas touched\n- [ ] yes\n';

/** `description` against a fake API (127.0.0.1), as index.test.mjs does. */
async function describe_(files, body = BODY, title = 'CICD-02: x') {
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url.startsWith('/repos/o/r/pulls/5/files')) return res.end(JSON.stringify(files));
    return res.writeHead(404).end('{"message":"Not Found"}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-rules-weak-'));
  const event = path.join(dir, 'event.json');
  const summary = path.join(dir, 'summary.md');
  fs.writeFileSync(event, JSON.stringify({ pull_request: { number: 5, title, body, changed_files: files.length, base: { sha: 'b'.repeat(40) }, head: { repo: { full_name: 'o/r' } } } }));
  const env = { PATH: process.env.PATH, PR_RULES_RETRY_MS: '1', GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 'test-token-not-real', GITHUB_EVENT_PATH: event, GITHUB_STEP_SUMMARY: summary };
  const result = await new Promise((resolve) => execFile(process.execPath, [INDEX, 'description'], { env }, (err, stdout) => resolve({ code: err?.code ?? 0, stdout })));
  result.summary = fs.existsSync(summary) ? fs.readFileSync(summary, 'utf8') : '';
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
  return result;
}

test('CICD-02@PoC item 2: `description` warns on a light PR, keeps exit 0, and test lines cannot inject commands', async () => {
  const r = await describe_([file(FILE, [EVIL])]);
  assert.equal(r.code, 0, r.stdout);
  const warnings = r.stdout.split('\n').filter((l) => l.startsWith('::warning::'));
  assert.equal(warnings.length, 1, r.stdout);
  assert.doesNotMatch(r.stdout, /^::error::/m);
  assert.doesNotMatch(warnings[0].slice('::warning::'.length), /::|%0A|\r|##\[/);
  assert.match(r.summary, /лише попередження/);
  assert.match(r.summary, /Змінені тести: <ID вимоги>/);
  assert.doesNotMatch(r.summary, /pwn/);
  // The exit code of a failing description stays as it was.
  assert.equal((await describe_([file(FILE, [EVIL])], BODY, 'no id')).code, 1);
});

test('CICD-02@PoC item 2: `description` says nothing for a sensitive or reviewed-doc PR, or an explained one', async () => {
  const weak = file(FILE, ['-  expect(a).toBe(1);']);
  for (const other of [{ filename: 'infra/x.tf', status: 'modified', patch: '+x' }, { filename: 'AGENTS.md', status: 'modified', patch: '+x' }]) {
    assert.doesNotMatch((await describe_([weak, other])).stdout, /::warning::Test/, other.filename);
  }
  const r = await describe_([weak], `${BODY}Змінені тести: CICD-02 — пункт 2 змінився, тест перевіряє нове\n`);
  assert.doesNotMatch(r.stdout, /::warning::Test/);
  assert.equal(r.summary, '');
});

test('CICD-02@PoC item 2: `local` prints the same as WARNING lines from the git diff and keeps exit 0', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-rules-weak-local-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' });
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  git('init', '-q', '-b', 'main');
  write('docs/requirements/prc/PRC-02.md', '# PRC-02\n');
  write('apps/web/src/a.test.ts', 'const a = 1;\nexpect(a).toBe(1);\n');
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  git('checkout', '-q', '-b', 'work');
  git('commit', '-q', '--allow-empty', '-m', 'estimate\n\nSP: 2 (P10 100 · P50 200 · P90 400 рядків)');
  write('apps/web/src/a.test.ts', 'const a = 1;\n');
  git('commit', '-q', '-a', '-m', 'work');
  write('body.md', `${BODY}Напрям: Інтерфейс (екрани продукту)\nРядок плану: поза планом\n`);
  const stdout = execFileSync(process.execPath, [INDEX, 'local', '--root', root, '--base', 'main', '--title', 'PRC-02: x', '--body-file', path.join(root, 'body.md')], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.match(stdout, /^WARNING Test weakened\? apps\/web\/src\/a\.test\.ts: 1 removed or changed assertion/m);
  fs.rmSync(root, { recursive: true, force: true });
});
