// Owner decision 2026-12-25 (CICD-02, docs/decisions/log/2026-12-25-owner-engine-checks.md): a PR that changes only
// recognition engine files the product does not use yet skips e2e and the integration shards; connecting a file brings
// the full run back; the daily check judges a skip on the merge commit; all shards run on main once a day.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { apiIntegrationNeeded, jobsToRun } from '../lib/ci-paths.mjs';
import { evaluate } from '../lib/daily.mjs';
import { selectE2e } from '../lib/e2e-select.mjs';
import { recordEngineIdle } from '../lib/engine-idle-at.mjs';
import { ENGINE_DIR as E, engineIdle, engineOnly } from '../lib/engine-idle.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const M = 'apps/api/src/modules/file-parsers';
const files = (...names) => names.map((filename) => ({ filename, status: 'modified' }));
const dirs = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function write(dir, entries) {
  for (const [name, text] of Object.entries(entries)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}
/** A product file that uses `used.ts` (and through it `deep.ts`); `idle.ts` and `helper.ts` are used by nobody. */
const BASE = {
  [`${M}/domain/encoding.ts`]: 'import { a } from "./engine/used.ts";\n',
  [`${E}/used.ts`]: 'export { b as a } from "./sub/deep.ts";\n',
  [`${E}/sub/deep.ts`]: 'export const b = 1;\n',
  [`${E}/idle.ts`]: 'import { a } from "./used.ts";\n',
  [`${E}/helper.ts`]: 'export const h = 1;\n',
  [`${E}/idle.test.ts`]: 'import "./idle.ts";\nimport "./helper.ts";\n',
};
function tree(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-idle-test-'));
  dirs.push(dir);
  return write(dir, { ...BASE, ...extra });
}
const idle = (root, ...names) => engineIdle(files(...names), { root });

test('engine files nothing outside uses are idle, alone or with documents and the module card', () => {
  const root = tree();
  for (const f of ['idle.ts', 'helper.ts', 'idle.test.ts', 'new.ts']) assert.equal(idle(root, `${E}/${f}`), true, f);
  assert.equal(idle(root, `${E}/idle.ts`, `${M}/README.md`, 'docs/plans/wave-4.md', 'AGENTS.md'), true);
});

test('a used file, also one reached through the engine, is not idle', () => {
  const root = tree();
  assert.equal(idle(root, `${E}/used.ts`), false);
  assert.equal(idle(root, `${E}/sub/deep.ts`), false);
  assert.equal(idle(root, `${E}/idle.ts`, `${E}/sub/deep.ts`), false);
});

test('any other path, an integration test, a non-.ts file or a path trick is not idle', () => {
  const root = tree();
  for (const other of ['apps/api/src/main.ts', 'tools/req-check/index.mjs', 'package.json', '.github/workflows/pr-checks.yml', `${M}/index.ts`, `${M}/domain/x.ts`, `${M}/domain/engine2/x.ts`, 'docs/requirements/arc/ARC-01.md']) {
    assert.equal(idle(root, `${E}/idle.ts`, other), false, other);
  }
  for (const f of [`${E}/a.it.test.ts`, `${E}/data.json`, `${E}/README.md`, `${E}/x.tsx`, `${E}/../x.ts`, `${E}/idle..ts`, `${M}/domain/Engine/idle.ts`]) {
    assert.equal(idle(root, f), false, f);
  }
  assert.equal(idle(root, `${M}/README.md`, 'docs/x.md'), false, 'nothing of the engine');
});

test('fail closed: truncated, empty, no engine folder, an unreadable tree', () => {
  const root = tree();
  assert.equal(engineIdle(files(`${E}/idle.ts`), { root, truncated: true }), false);
  assert.equal(engineIdle([], { root }), false);
  assert.equal(engineIdle(undefined, { root }), false);
  assert.equal(engineIdle(files(`${E}/idle.ts`), { root: path.join(root, 'nowhere') }), false);
  const broken = tree();
  // A directory that cannot be listed: a file where a top folder is expected.
  fs.writeFileSync(path.join(broken, 'packages'), '');
  assert.equal(engineIdle(files(`${E}/idle.ts`), { root: broken }), false);
});

test('connecting a file brings the full run back, for it and for what it imports: every way of pointing at it', () => {
  const at = 'apps/api/src/modules/imports/run.ts';
  const rel = '../file-parsers/domain/engine';
  for (const text of [
    `import { x } from "${rel}/idle.ts";`,
    `export * from "${rel}/idle.ts";`,
    `const x = await import("${rel}/idle.ts");`,
    `const w = new Worker(new URL(\`${rel}/idle.ts\`, import.meta.url));`,
    `readFileSync("${rel}/idle.ts?raw");`,
    `import "${rel}/idle.js";`,
  ]) {
    const root = tree({ [at]: `${text}\n` });
    assert.equal(idle(root, `${E}/idle.ts`), false, text);
    assert.equal(idle(root, `${E}/used.ts`), false, text);
    assert.equal(idle(root, `${E}/helper.ts`), true, text);
  }
  // Through the engine's index and through a test helper that code outside loads, integration tests included.
  const viaIndex = tree({ [`${E}/index.ts`]: 'export * from "./idle.ts";\n', [at]: `import "${rel}/index.ts";\n` });
  assert.equal(idle(viaIndex, `${E}/idle.ts`), false);
  const viaHelper = tree({ 'apps/api/test/x.it.test.ts': 'import "../src/modules/file-parsers/domain/engine/idle.test.ts";\n' });
  assert.equal(idle(viaHelper, `${E}/helper.ts`), false);
  for (const top of ['packages/a/src/x.ts', 'tools/a/x.mjs']) {
    const root = tree({ [top]: `import "../../${top.startsWith('tools') ? '' : '../'}apps/api/src/modules/file-parsers/domain/engine/idle.ts";\n` });
    assert.equal(idle(root, `${E}/idle.ts`), false, top);
  }
});

// Whole-statement type imports are erased before code runs, so no e2e or integration result can depend on them; `api
// checks` and `web`, which this rule never skips, check the types.
test('a whole-statement type import or re-export is not a use', () => {
  const at = 'apps/api/src/modules/imports/run.ts';
  const to = '../file-parsers/domain/engine/idle.ts';
  for (const text of [
    `import type { X } from "${to}";`,
    `import type { X, Y as Z } from '${to}';`,
    `import type X from "${to}";`,
    `import type from from "${to}";`,
    `import type * as X from "${to}";`,
    `export type { X } from "${to}";`,
    `export type * from "${to}";`,
    `export type * as X from "${to}";`,
    `  import type {\n  X,\n  Y,\n} from "${to}";`,
    `export type {\r\n  X,\r\n} from\r\n  "${to}";`,
  ]) {
    const root = tree({ [at]: `${text}\n` });
    assert.equal(idle(root, `${E}/idle.ts`), true, text);
    assert.equal(idle(root, `${E}/used.ts`), false, `the product import stays: ${text}`);
  }
});

test('anything that is not a whole-statement type import stays a use', () => {
  const at = 'apps/api/src/modules/imports/run.ts';
  const to = '../file-parsers/domain/engine/idle.ts';
  for (const text of [
    `import { type X, y } from "${to}";`,
    `import { type X } from "${to}";`,
    `export { type X } from "${to}";`,
    `import type from "${to}";`,
    `import x from "${to}";`,
    `import "${to}";`,
    `type X = import("${to}").X;`,
    `const x: typeof import("${to}") = y;`,
    `import type { X } from "./x.ts"; import { y } from "${to}";`,
    // A type import before or around the value import must not swallow it.
    `import type { X } from "${to}";\nimport { y } from "${to}";`,
    `export type { X };\nimport { y } from "${to}";`,
    `/*\nimport type {\n*/\nimport { y } from "${to}";`,
    `/*\nimport type {\n*/\nimport y from "./x.ts";\nexport * from "${to}"; // } from "z"`,
  ]) {
    const root = tree({ [at]: `${text}\n` });
    assert.equal(idle(root, `${E}/idle.ts`), false, text);
  }
});

test('the #2571 shape: a used adapter that only types against the engine index leaves what the index reaches idle', () => {
  const extra = {
    [`${E}/index.ts`]: 'export * from "./idle.ts";\n',
    [`${M}/adapters/excel/unzip.ts`]: 'import type { Unzip } from "../../domain/engine/index.ts";\nexport const unzip: Unzip = () => 1;\n',
    [`${M}/index.ts`]: 'export { unzip } from "./adapters/excel/unzip.ts";\n',
    'apps/api/src/main.ts': 'import { unzip } from "./modules/file-parsers/index.ts";\n',
  };
  assert.equal(idle(tree(extra), `${E}/idle.ts`), true);
});

test('an integration test inside the engine is a start: the shards run it', () => {
  const root = tree({ [`${E}/a.it.test.ts`]: 'import "./idle.ts";\n' });
  assert.equal(idle(root, `${E}/idle.ts`), false);
  assert.equal(idle(root, `${E}/used.ts`), false);
  assert.equal(idle(root, `${E}/helper.ts`), true);
  const nested = tree({ [`${E}/sub/a.it.test.ts`]: 'import "../helper.ts";\n' });
  assert.equal(idle(nested, `${E}/helper.ts`), false);
});

test('a path that cannot be followed file by file makes every engine file used', () => {
  const at = 'apps/api/src/modules/imports/run.ts';
  for (const [file, text] of [
    [at, 'readdirSync(new URL("../file-parsers/domain/engine", import.meta.url));'],
    [at, 'const d = "../file-parsers/domain/engine/";'],
    [at, 'readdirSync("../file-parsers/domain/engine/sub");'],
    [at, 'await import(`../file-parsers/domain/engine/${name}.ts`);'],
    [`${M}/domain/load.ts`, 'await import(`./${a ?? b}.ts`);'],
    [`${M}/domain/load.ts`, 'await import(`./eng${x}`);'],
    [at, 'const g = "apps/api/src/modules/file-parsers/domain/engine/**/*.ts";'],
    [at, "const g = '@api/modules/file-parsers/domain/engine/idle.ts';"],
  ]) {
    const root = tree({ [file]: `${text}\n` });
    assert.equal(idle(root, `${E}/helper.ts`), false, text);
  }
  // The rule's own folder may name the engine; a comment without quotes too; build output and packages are not code.
  const root = tree({
    'tools/pr-rules/lib/x.mjs': 'const D = "apps/api/src/modules/file-parsers/domain/engine";\n',
    [at]: '// see apps/api/src/modules/file-parsers/domain/engine\n',
    'apps/api/dist/x.js': 'import "../src/modules/file-parsers/domain/engine/helper.ts";\n',
    'apps/api/node_modules/a/x.js': 'import "../../src/modules/file-parsers/domain/engine/helper.ts";\n',
    'evaluator/x.ts': 'import "../apps/api/src/modules/file-parsers/domain/engine/helper.ts";\n',
  });
  assert.equal(idle(root, `${E}/helper.ts`), true);
});

test('a deleted or renamed file: still imported (from outside or by a used file) runs everything, else idle', () => {
  const root = tree();
  fs.rmSync(path.join(root, `${E}/used.ts`));
  assert.equal(engineIdle([{ filename: `${E}/used.ts`, status: 'removed' }], { root }), false);
  const deep = tree();
  fs.rmSync(path.join(deep, `${E}/sub/deep.ts`));
  assert.equal(idle(deep, `${E}/sub/deep.ts`), false);
  const gone = tree();
  fs.rmSync(path.join(gone, `${E}/helper.ts`));
  assert.equal(idle(gone, `${E}/helper.ts`), true);
  const renamed = (from, to) => engineIdle([{ filename: to, previous_filename: from, status: 'renamed' }], { root: tree() });
  assert.equal(renamed(`${E}/old.ts`, `${E}/helper.ts`), true);
  assert.equal(renamed(`${E}/old.ts`, `${E}/used.ts`), false);
  assert.equal(renamed(`${E}/used.ts`, `${E}/helper.ts`), false, 'renamed away from a used name');
  assert.equal(renamed(`${M}/domain/x.ts`, `${E}/helper.ts`), false, 'moved into the engine');
  assert.equal(renamed(`${E}/helper.ts`, `${M}/domain/x.ts`), false, 'moved out');
});

test('this repository: the file the product imports runs everything', () => {
  assert.equal(idle(ROOT, `${E}/text/evidence.ts`), false);
  assert.equal(idle(ROOT, `${E}/text/not-connected-yet.ts`), true);
});

test('idle skips e2e and the integration shards only; web, the api checks and the rest are unchanged', () => {
  // An engine file of a money category would run every e2e spec without the answer.
  const change = files(`${E}/ledger.ts`, `${M}/README.md`);
  const off = jobsToRun(change);
  const on = jobsToRun(change, { engineIdle: true });
  assert.equal(off.e2e, true);
  assert.deepEqual(on, { ...off, e2e: false });
  assert.deepEqual([on.web, on.api], [true, true]);
  assert.equal(apiIntegrationNeeded(change), true);
  assert.equal(apiIntegrationNeeded(change, { engineIdle: true }), false);
  assert.deepEqual(selectE2e(change, { root: ROOT }), { run: true, all: true, specs: [] });
  assert.deepEqual(selectE2e(change, { root: ROOT, engineIdle: true }), { run: false, all: false, specs: [] });
  for (const engineIdle of ['true', 1, undefined]) assert.equal(apiIntegrationNeeded(change, { engineIdle }), true, String(engineIdle));
  assert.equal(apiIntegrationNeeded(change, { truncated: true, engineIdle: true }), true);
  assert.equal(jobsToRun(change, { truncated: true, engineIdle: true }).e2e, true);
  assert.deepEqual(selectE2e(change, { truncated: true, engineIdle: true }).all, true);
});

test('the `changes` job: an engine-only PR of idle files gets no e2e and no shards, and says why; a used file gets both', async () => {
  const run = async (names, root) => {
    const server = http.createServer((req, res) => res.setHeader('content-type', 'application/json').end(JSON.stringify(files(...names))));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-idle-cli-'));
    dirs.push(dir);
    const event = path.join(dir, 'event.json');
    fs.writeFileSync(event, JSON.stringify({ pull_request: { number: 5, draft: false, title: 'CICD-02: x', body: '', changed_files: names.length, base: { sha: 'b'.repeat(40) } } }));
    const env = { PATH: process.env.PATH, PR_RULES_RETRY_MS: '1', GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 'test-token-not-real', GITHUB_EVENT_PATH: event, GITHUB_WORKSPACE: root };
    const out = await new Promise((resolve, reject) => execFile(process.execPath, [path.join(ROOT, 'tools/pr-rules/index.mjs'), 'changes'], { env }, (err, stdout) => (err ? reject(err) : resolve(stdout))));
    server.close();
    return out;
  };
  const root = tree();
  const off = await run([`${E}/ledger.ts`, `${M}/README.md`], root);
  assert.match(off, /does not use yet: e2e and the integration shards are skipped/);
  assert.match(off, /^web=true\napi=true\nlocal-env=false\ninfra=false\ne2e=false\napi_integration=false\ne2e_specs=\ndeferred=false$/m);
  const on = await run([`${E}/used.ts`], root);
  assert.doesNotMatch(on, /skipped/);
  assert.match(on, /\napi_integration=true\n/);
});

const JOBS = ['web', 'api', 'e2e'];
const SKIPPED = ['e2e', 'api ${{ matrix.part }}'];
const checkRuns = ['web', 'api', ...SKIPPED].map((name, i) => ({ id: 100 + i, name, app: 'github-actions', status: 'completed', conclusion: SKIPPED.includes(name) ? 'skipped' : 'success', completed_at: '2026-12-26T09:50:00Z' }));
const merged = (over) => ({ number: 90, title: 'CICD-02: x', merged_at: '2026-12-26T10:00:00Z', base_ref: 'main', head_sha: 'a'.repeat(40), merge_commit_sha: 'c'.repeat(40), labels: [], reviews: [], comments: [], files: files(`${E}/ledger.ts`), checkRuns, requiredJobs: JOBS, ...over });
const ciFindings = (pr) =>
  evaluate({ now: '2026-12-26T12:00:00Z', window: { since: '2026-12-25T11:00:00Z', until: '2026-12-26T12:00:00Z' }, owner: 'o', main: { name: 'main', head: 'c'.repeat(40) }, activities: [], commits: [], branches: [], pulls: [pr] })
    .findings.map((f) => f.message)
    .filter((m) => m.startsWith('CI не зелений'));

test('daily check: skipped e2e and shards pass only for a PR recorded as idle at its merge commit', () => {
  assert.deepEqual(ciFindings(merged({ engineIdle: true })), []);
  for (const engineIdle of [false, undefined]) {
    const [m, ...rest] = ciFindings(merged({ engineIdle }));
    assert.equal(rest.length, 0);
    assert.match(m, /e2e: skipped/);
    assert.match(m, /api \$\{\{ matrix\.part \}\}: skipped/);
  }
});

test('daily check: the answer is read from the tree of the merge commit, not from today’s; unreadable is not idle', () => {
  const root = tree();
  write(root, { 'packages/p/x.ts': 'export {};\n', 'tools/t/x.mjs': 'export {};\n' });
  const git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
  const commit = () => (git('add', '-A'), git('commit', '-qm', 'x'), git('rev-parse', 'HEAD'));
  git('init', '-q');
  const before = commit();
  write(root, { 'apps/api/src/modules/imports/run.ts': 'import "../file-parsers/domain/engine/idle.ts";\n' });
  const connected = commit();
  const pr = (sha, over) => ({ merge_commit_sha: sha, files: files(`${E}/idle.ts`), ...over });
  const pulls = [pr(before), pr(connected), pr('d'.repeat(40)), pr('--output=x'), pr(before, { filesTruncated: true }), pr(before, { files: files('apps/api/src/main.ts'), engineIdle: undefined })];
  recordEngineIdle(pulls, root);
  assert.deepEqual(pulls.map((p) => p.engineIdle), [true, false, false, false, false, undefined]);
  assert.equal(engineOnly(files('docs/x.md')), false);
});

const wf = (name) => fs.readFileSync(path.join(ROOT, '.github/workflows', name), 'utf8');
const job = (text, name) => new RegExp(`^ {2}${name}:\\n((?: {4,}.*\\n|\\s*\\n)*)`, 'm').exec(text)?.[1] ?? '';
const code = (text) => text.replace(/^\s*#.*\n/gm, '').trimEnd();

test('integration-main: daily and by hand, the shards of pr-checks.yml under their own check names', () => {
  const main = wf('integration-main.yml');
  assert.match(main, /^on:\n {2}schedule:\n {4}- cron: '[1-5]?\d \d+ \* \* \*'[^\n]*\n {2}workflow_dispatch:\n\npermissions: \{\}\n\nconcurrency:\n {2}group: integration-main\n {2}cancel-in-progress: false\n/m);
  const shards = (text, name) => code(job(text, name).slice(job(text, name).indexOf('    strategy:\n')));
  assert.equal(shards(main, 'integration'), shards(wf('pr-checks.yml'), 'api-integration'));
  assert.match(job(main, 'integration'), /^ {4}name: main \$\{\{ matrix\.part \}\}\n {4}permissions:\n {6}contents: read\n {4}strategy:\n/);
});

test('integration-main: only `alert` writes issues; a failed or timed-out shard on main alerts; no repository code there', () => {
  const main = wf('integration-main.yml');
  const alert = code(job(main, 'alert'));
  assert.match(alert, /^ {4}needs: integration\n {4}if: always\(\) && \(needs\.integration\.result == 'failure' \|\| needs\.integration\.result == 'cancelled'\) && github\.ref == 'refs\/heads\/main'\n/);
  assert.match(alert, /^ {4}permissions:\n {6}issues: write/m);
  assert.doesNotMatch(alert, /uses:|setup-node|\bnode |pnpm|checkout/);
  assert.match(alert, /labels=main-check/);
  assert.equal([...code(main).matchAll(/:\s*write\b/g)].length, 1);
  for (const m of main.matchAll(/uses: (\S+)/g)) assert.match(m[1], /@[0-9a-f]{40}$/, m[1]);
  assert.match(wf('daily-main-check.yml'), /fetch-depth: 0/);
});

test('integration-main: the alert has its own issue, found by its marker among the bot’s issues', () => {
  const alert = code(job(wf('integration-main.yml'), 'alert'));
  assert.match(alert, /<!-- main-check:integration-main -->/);
  assert.match(alert, /\(\.html_url \| contains\("\/issues\/"\)\) and \.user\.login=="github-actions\[bot\]"/);
  assert.match(alert, /contains\("<!-- main-check:integration-main -->"\)/);
  assert.doesNotMatch(alert, /per_page=1"/);
});
