// Owner decision 2026-12-07: e2e runs after a merge to main (e2e-main.yml); a PR runs it only for specs, harness
// and pipeline changes. The two workflows must run the same steps, and the main one must signal a failure.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { jobsToRun } from '../lib/ci-paths.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const read = (f) => fs.readFileSync(`${ROOT}.github/workflows/${f}`, 'utf8');
const pr = read('pr-checks.yml');
const main = read('e2e-main.yml');
const stepsOf = (wf, stop) => {
  const job = /^ {2}e2e:\n((?: {4,}.*\n|\s*\n)*)/m.exec(wf)[1];
  const from = job.indexOf('    steps:\n');
  const to = stop ? job.indexOf(stop) : job.length;
  return job.slice(from, to).trimEnd();
};

test('e2e-main: runs on push to main, tests the latest main, comments on the main-check issue on failure', () => {
  assert.match(main, /^on:\n {2}push:\n {4}branches: \[main\]\n/m);
  assert.match(main, /^permissions: \{\}$/m);
  assert.match(main, /cancel-in-progress: true/);
  assert.match(main, /^ {2}alert:\n(?: {4}.*\n)*? {4}needs: e2e\n/m);
  assert.match(main, /^ {2}alert:\n(?: {4}.*\n)*? {4}if: failure\(\) && needs\.e2e\.result == 'failure' && github\.ref == 'refs\/heads\/main'\n/m);
  assert.match(main, /labels=main-check/);
  assert.doesNotMatch(main, /pull_request/);
});

test('e2e-main: the steps are the steps of the e2e job in pr-checks.yml', () => {
  assert.equal(stepsOf(main), stepsOf(pr));
});

test('e2e-main: services, env and timeout of the e2e job equal those in pr-checks.yml', () => {
  const head = (wf) => {
    const job = /^ {2}e2e:\n((?: {4,}.*\n|\s*\n)*)/m.exec(wf)[1];
    const from = job.indexOf('    timeout-minutes:');
    return job.slice(from, job.indexOf('    steps:\n')).trimEnd();
  };
  assert.ok(head(main).includes('services:') && head(main).includes('DATABASE_URL'));
  assert.equal(head(main), head(pr));
});

test('e2e-main: every action is pinned by SHA', () => {
  for (const m of main.matchAll(/uses: (\S+)/g)) assert.match(m[1], /@[0-9a-f]{40}$/, m[1]);
});

test('the PR runs e2e only for specs, harness or pipeline', () => {
  const f = (...n) => n.map((filename) => ({ filename }));
  assert.equal(jobsToRun(f('apps/web/src/routes/Settings.tsx', 'apps/api/src/x.ts')).e2e, false);
  assert.equal(jobsToRun(f('apps/web/e2e/settings.spec.ts')).e2e, true);
  assert.equal(jobsToRun(f('.github/workflows/e2e-main.yml')).e2e, true);
  assert.equal(jobsToRun([]).e2e, true); // fail closed
  // security review #1327: the API side of the harness and the web manifest (its `e2e` script) are harness too.
  assert.equal(jobsToRun(f('apps/api/test/e2e-support.ts')).e2e, true);
  assert.equal(jobsToRun(f('apps/web/package.json')).e2e, true);
  assert.equal(jobsToRun(f('apps/api/test/e2e-support.test.ts')).e2e, false);
});
