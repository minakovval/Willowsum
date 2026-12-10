// S1 part 2 (docs/plans/release-ui-base.md): the `workflow_run` job that comments the before/after of the screenshots. It has a
// write token and reads artifacts of PRs, so each rule of the trust model has its own test.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { REQUIRED_WORKFLOWS } from '../lib/workflows.mjs';
import { runScripts } from './sec87-workflows.test.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const code = (t) => t.replace(/^\s*#.*$/gm, '').replace(/\s#\s.*$/gm, '');
const WF = '.github/workflows/screenshots-diff.yml';
const wf = () => code(read(WF));
const SCRIPT = code(read('tools/screenshots/pr-diff.mjs').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, ''));

test('S1 part 2 item 1: screenshots-diff.yml is triggered only by workflow_run of `screenshots` when completed', () => {
  const on = /^on:\n((?: {2,}.*\n|\s*\n)*)/m.exec(wf())?.[1] ?? '';
  assert.equal(on.trim().replace(/\s+\n/g, '\n'), 'workflow_run:\n    workflows: [screenshots]\n    types: [completed]');
  assert.doesNotMatch(wf(), /pull_request_target|issue_comment|workflow_dispatch/);
});

test('S1 part 2 item 1: the job never checks out or runs PR code: the checkout is the default branch only', () => {
  const text = wf();
  const checkouts = [...text.matchAll(/uses: actions\/checkout@[^\n]*\n((?: {8,}.*\n)*)/g)];
  assert.equal(checkouts.length, 1);
  assert.match(checkouts[0][1], /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
  assert.match(checkouts[0][1], /persist-credentials: false/);
  assert.doesNotMatch(checkouts[0][1], /repository:|token:/);
  // No value that names the PR's commit or branch anywhere in the workflow (checkout, env, run, artifact download).
  assert.doesNotMatch(text, /head_sha|head_branch|head_ref|head_repository|pull_requests|workflow_run\.(?:display_title|head_commit)/);
  assert.doesNotMatch(text, /download-artifact|run-id|pnpm|npm |yarn/, 'artifacts are read by the repository script, nothing is installed or run from them');
});

test('S1 part 2 item 1: least privilege — no permissions at the top, and the job has exactly contents read, actions read, pull-requests write', () => {
  const text = wf();
  assert.match(text, /^permissions: \{\}$/m);
  const perms = /^ {4}permissions:\n((?: {6}.*\n)+)/m.exec(text)?.[1] ?? '';
  const got = perms.trim().split('\n').map((l) => l.trim().split(/\s+/).slice(0, 2).join(' '));
  assert.deepEqual(got, ['contents: read', 'actions: read', 'pull-requests: write']);
  assert.equal([...text.matchAll(/^ {2}[a-z-]+:\n/gm)].length, 1, 'one job');
});

test('S1 part 2 item 1: every action is pinned by a full commit SHA', () => {
  for (const file of ['.github/workflows/screenshots-diff.yml', '.github/workflows/screenshots.yml']) {
    const uses = [...code(read(file)).matchAll(/uses: (\S+)/g)].map((m) => m[1]);
    assert.ok(uses.length >= 2, file);
    for (const u of uses) assert.match(u, /@[0-9a-f]{40}$/, `${file}: ${u}`);
  }
});

test('S1 part 2 item 1: no `${{ }}` expression inside `run:`; event values reach the script through env', () => {
  for (const { script } of runScripts(read(WF))) assert.doesNotMatch(script, /\$\{\{/);
  const env = /name: Compare the artifacts and comment\n {8}env:\n((?: {10}.*\n)+)/.exec(wf())?.[1] ?? '';
  assert.match(env, /RUN_ID: \$\{\{ github\.event\.workflow_run\.id \}\}/);
  assert.match(env, /GITHUB_TOKEN: \$\{\{ secrets\.GITHUB_TOKEN \}\}/);
});

test('S1 part 2 item 1: report only — the job is continue-on-error, only for successful pull_request runs, and is no required check', () => {
  const text = wf();
  assert.match(text, /^ {4}continue-on-error: true/m);
  assert.match(text, /^ {4}if: github\.event\.workflow_run\.event == 'pull_request' && github\.event\.workflow_run\.conclusion == 'success'$/m);
  assert.ok(!REQUIRED_WORKFLOWS.includes(WF));
});

test('S1 part 2 item 1: the pictures stay artifacts — the sheet is uploaded as `screenshots-diff` and nothing is committed or pushed', () => {
  const text = wf();
  assert.match(text, /name: screenshots-diff\n/);
  assert.doesNotMatch(text + SCRIPT, /git (?:add|commit|push)|contents: write/);
});

test('S1 part 2 item 1: the script takes the PR number from the API, never from the artifact, and runs nothing from it', () => {
  assert.doesNotMatch(SCRIPT, /manifest\.(?:pr|number|pull)|\.pr\b.*readFileSync|require\(|eval\(|new Function|spawn\(|(?<![.\w])exec\(|import\(/);
  assert.match(SCRIPT, /selectPr\(run, pulls, repo\)/);
  assert.match(SCRIPT, /pr\.head\.sha !== run\.head_sha/);
  assert.match(SCRIPT, /now\.head\.sha !== run\.head_sha/);
  // The only program started is `unzip`, with arguments as an array (no shell).
  const progs = [...SCRIPT.matchAll(/execFileSync\("([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(progs)], ['unzip']);
  assert.doesNotMatch(SCRIPT, /shell:\s*true/);
});

test('S1 part 2 item 1: screenshots.yml also builds `main` (push, branches main only), still with a read-only token and no secrets', () => {
  const text = code(read('.github/workflows/screenshots.yml'));
  assert.match(text, /^ {2}push:\n {4}branches: \[main\]\n {4}paths:/m);
  assert.doesNotMatch(text, /pull_request_target|secrets\.|contents: write|pull-requests: write/);
  assert.match(text, /^permissions:\n {2}contents: read$/m);
  assert.match(text, /name: screenshots\n/);
});

test('S1 part 2 item 1 (sec review): the ADR-0008 exception is exactly one job, three pinned actions, one script and one secret', () => {
  const text = wf();
  const jobs = /^jobs:\n((?:(?: {2,}.*)?\n)*)/m.exec(text)?.[1] ?? '';
  assert.deepEqual([...jobs.matchAll(/^ {2}(\S[^:]*):/gm)].map((m) => m[1]), ['comment'], 'one job, whatever its name');
  assert.doesNotMatch(text, /write-all|read-all/);
  assert.deepEqual([...text.matchAll(/secrets\.([\w-]+)/g)].map((m) => m[1]), ['GITHUB_TOKEN'], 'no secret but the job token');
  assert.deepEqual(
    [...text.matchAll(/uses: ([^@\s]+)@/g)].map((m) => m[1]),
    ['actions/checkout', 'actions/setup-node', 'actions/upload-artifact'],
  );
  assert.deepEqual(
    runScripts(read(WF)).map((s) => s.script.trim().replace(/\n\s+/g, '\n')),
    ['mkdir -p "$WORK_DIR"\nnode tools/screenshots/pr-diff.mjs'],
    'nothing else runs on the runner, nothing from an artifact',
  );
});


// S3 (docs/plans/release-ui-base.md): the approved set is read by the same job, as data, through the API.
const REMOTE = code(read('tools/screenshots/approved-remote.mjs').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, ''));

test('S3 item 1: the job reads the approved branch only through the API — no second checkout, no git, no ref taken from the event', () => {
  const text = wf();
  assert.equal([...text.matchAll(/uses: actions\/checkout@/g)].length, 1, 'still one checkout: the default branch');
  assert.doesNotMatch(text, /screenshots-approved|git (?:fetch|clone|checkout|pull|worktree)/, 'the branch name lives in the script of the default branch');
  assert.doesNotMatch(REMOTE, /child_process|execFile|spawn|eval\(|new Function|import\(/);
  assert.match(REMOTE, /\/git\/ref\/heads\/\$\{BRANCH\}/);
  assert.match(REMOTE, /\/contents\/\$\{file\}\?ref=\$\{commit\}/, 'files are read at the commit sha of the tip');
  assert.match(REMOTE, /validateManifest\(/);
  const progs = [...SCRIPT.matchAll(/execFileSync\("([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(progs)], ['unzip'], 'still the only program');
});

test('S3 item 2: the permissions stay minimal — reading the branch needs no new permission and nothing writes to it', () => {
  const text = wf();
  const perms = /^ {4}permissions:\n((?: {6}.*\n)+)/m.exec(text)?.[1] ?? '';
  assert.deepEqual(perms.trim().split('\n').map((l) => l.trim().split(/\s+/).slice(0, 2).join(' ')), ['contents: read', 'actions: read', 'pull-requests: write']);
  assert.doesNotMatch(REMOTE, /"(?:PUT|POST|PATCH|DELETE)"/, 'the approved branch is never written from CI');
});

test('S3 item 3: non-blocking — the job stays continue-on-error and not required, and the approved step is caught', () => {
  assert.match(wf(), /^ {4}continue-on-error: true/m);
  assert.ok(!REQUIRED_WORKFLOWS.includes(WF));
  assert.match(SCRIPT, /try \{\s*const a = await fetchApproved[\s\S]*?\} catch \(e\) \{\s*ctx\.approved = \{ state: "error"/);
  assert.match(SCRIPT, /cli\(\)\.catch\(\(e\) => warn\(e\.message\)\)/);
});
