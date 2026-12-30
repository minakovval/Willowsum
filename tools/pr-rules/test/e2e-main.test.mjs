// Owner decision 2026-12-07: e2e runs on main (e2e-main.yml); a PR runs it only for specs, harness and pipeline
// changes. Owner decision 2026-12-10 (option «г»): on main it runs hourly, only when app code changed since the last
// successful run (job `decide`, lib/e2e-main.mjs). The two workflows must run the same steps, and the main one must signal a failure.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { e2eMainNeeded, jobsToRun } from '../lib/ci-paths.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const read = (f) => fs.readFileSync(`${ROOT}.github/workflows/${f}`, 'utf8');
const pr = read('pr-checks.yml');
const main = read('e2e-main.yml');
// The job that runs the specs: `e2e` on main; in a PR the matrix `e2e-parts`, whose gate is `e2e` (CICD-02).
const jobOf = (wf) => new RegExp(`^ {2}${wf === pr ? 'e2e-parts' : 'e2e'}:\\n((?: {4,}.*\\n|\\s*\\n)*)`, 'm').exec(wf)[1];
// The artifact of each part has a name of its own; nothing else in the steps may differ.
const stepsOf = (wf) => {
  const job = jobOf(wf);
  return job.slice(job.indexOf('    steps:\n')).trimEnd().replace('name: e2e-report-${{ matrix.id }}', 'name: e2e-report');
};

test('e2e-main: 3-hourly schedule at an off-minute and manual dispatch, no push; e2e waits for `decide`; alert names the range', () => {
  assert.match(main, /^on:\n {2}schedule:\n {4}- cron: '(?!0 )([1-5]?\d) \*\/3 \* \* \*'\n {2}workflow_dispatch:\n/m);
  assert.doesNotMatch(main, /^ {2}push:/m);
  assert.match(main, /^permissions: \{\}$/m);
  assert.match(main, /^concurrency:\n {2}group: e2e-main\n {2}cancel-in-progress: false\n/m);
  assert.match(main, /^ {2}e2e:\n(?: {4}.*\n)*? {4}needs: decide\n/m);
  assert.match(main, /^ {2}e2e:\n(?: {4}.*\n)*? {4}if: needs\.decide\.outputs\.needed == 'true'\n/m);
  assert.match(main, /^ {2}alert:\n(?: {4}.*\n)*? {4}needs: \[decide, e2e\]\n/m);
  assert.match(main, /^ {2}alert:\n(?: {4}.*\n)*? {4}if: always\(\) && \(needs\.decide\.result == 'failure' \|\| needs\.decide\.result == 'cancelled' \|\| needs\.e2e\.result == 'failure' \|\| needs\.e2e\.result == 'cancelled'\) && github\.ref == 'refs\/heads\/main'\n/m);
  assert.match(main, /labels=main-check/);
  assert.match(main, /BASE: \$\{\{ needs\.decide\.outputs\.base \}\}/);
  assert.match(main, /\$\{BASE\}\.\.\$\{SHA\}/);
  assert.doesNotMatch(main, /pull_request/);
});

test('e2e-main: the alert has its own issue, found by its marker among the bot’s issues', () => {
  const alert = /^ {2}alert:\n((?: {4,}.*\n|\s*\n)*)/m.exec(main)[1];
  assert.match(alert, /marker="<!-- main-check:e2e-main -->"/);
  assert.match(alert, /\(\.html_url \| contains\("\/issues\/"\)\) and \.user\.login=="github-actions\[bot\]" and \(\(\.body \/\/ ""\) \| contains\("<!-- main-check:e2e-main -->"\)\)/);
  assert.match(alert, /-f body="\$\{marker\}"\$'\\n'"\$text" -f 'labels\[\]=main-check'/);
  assert.doesNotMatch(alert, /per_page=1"/);
});

test('e2e-main: `decide` has a read-only token, the whole history, and runs the tested script', () => {
  const job = /^ {2}decide:\n((?: {4,}.*\n|\s*\n)*)/m.exec(main)?.[1] ?? '';
  assert.match(job, /^ {4}permissions:\n {6}contents: read\n {6}actions: read[^\n]*\n(?! {6})/m);
  assert.match(job, /fetch-depth: 0/);
  assert.match(job, /persist-credentials: false/);
  assert.match(job, /node tools\/pr-rules\/index\.mjs e2e-main/);
  assert.match(job, /outputs:\n {6}needed: \${{ steps\.decide\.outputs\.needed \}\}\n {6}base: \$\{\{ steps\.decide\.outputs\.base \}\}/);
});

test('e2e-main: the steps are the steps of the e2e-parts job in pr-checks.yml', () => {
  assert.equal(stepsOf(main), stepsOf(pr));
});

test('e2e-main: services, env and timeout of the e2e job equal those of e2e-parts in pr-checks.yml', () => {
  const head = (wf) => {
    const job = jobOf(wf);
    const from = job.indexOf('    timeout-minutes:');
    return job.slice(from, job.indexOf('    steps:\n')).trimEnd();
  };
  // The allowed differences: the spec filter (owner 2026-12-12: a PR passes the `changes` output; main always runs every
  // spec) and the part of the matrix (CICD-02: main runs every spec on one stack).
  const same = (h) => h.split('\n').filter((l) => !/^ {6}(#|E2E_SPECS:|WS_E2E_PART:)/.test(l)).join('\n');
  assert.ok(head(main).includes('services:') && head(main).includes('DATABASE_URL'));
  assert.equal(same(head(main)), same(head(pr)));
  assert.match(head(pr), /^ {6}E2E_SPECS: \$\{\{ needs\.changes\.outputs\.e2e_specs \}\}$/m);
  assert.match(head(main), /^ {6}E2E_SPECS: ""$/m);
  assert.match(head(pr), /^ {6}WS_E2E_PART: \$\{\{ matrix\.split \}\}$/m);
  assert.doesNotMatch(main, /WS_E2E_PART/);
});

test('NFR-07 (owner 2026-12-12): the specs reach pnpm only through the environment, split into words, never inlined into the script', () => {
  for (const wf of [pr, main]) assert.match(stepsOf(wf), /^ {8}run: pnpm test:e2e \$E2E_SPECS$/m);
  assert.doesNotMatch(pr, /run:[^\n]*\$\{\{ *needs\.changes\.outputs\.e2e_specs/);
  assert.match(pr, /^ {6}e2e_specs: \$\{\{ steps\.paths\.outputs\.e2e_specs \}\}$/m);
});

test('e2e-main: every action is pinned by SHA', () => {
  for (const m of main.matchAll(/uses: (\S+)/g)) assert.match(m[1], /@[0-9a-f]{40}$/, m[1]);
});

test('main runs e2e for the paths the PR job runs it for, plus app code (one classification, ci-paths.mjs)', () => {
  for (const f of ['apps/web/e2e/a.spec.ts', 'apps/web/package.json', '.github/workflows/e2e-main.yml', 'tools/pr-rules/lib/ci-paths.mjs']) {
    assert.equal(jobsToRun([{ filename: f }]).e2e, true, f);
    assert.equal(e2eMainNeeded([f]), true, f);
  }
  assert.equal(jobsToRun([{ filename: 'apps/web/src/a.tsx' }]).e2e, true); // the accessibility spec (owner 2026-12-30)
  assert.equal(e2eMainNeeded(['apps/web/src/a.tsx']), true);
  assert.equal(jobsToRun([{ filename: 'apps/api/src/x.ts' }]).e2e, false);
  assert.equal(e2eMainNeeded(['apps/api/src/x.ts']), true);
});

test('the PR runs e2e only for specs, harness, pipeline or UI source', () => {
  const f = (...n) => n.map((filename) => ({ filename }));
  assert.equal(jobsToRun(f('apps/web/src/routes/Settings.tsx', 'apps/api/src/x.ts')).e2e, true); // owner 2026-12-30
  assert.equal(jobsToRun(f('apps/web/src/routes/Settings.test.tsx', 'apps/api/src/x.ts')).e2e, false);
  assert.equal(jobsToRun(f('apps/web/e2e/settings.spec.ts')).e2e, true);
  assert.equal(jobsToRun(f('.github/workflows/e2e-main.yml')).e2e, true);
  assert.equal(jobsToRun([]).e2e, true); // fail closed
  // security review #1327: the API side of the harness and the web manifest (its `e2e` script) are harness too.
  assert.equal(jobsToRun(f('apps/api/test/e2e-support.ts')).e2e, true);
  assert.equal(jobsToRun(f('apps/web/package.json')).e2e, true);
  assert.equal(jobsToRun(f('apps/api/test/e2e-support.test.ts')).e2e, false);
});
