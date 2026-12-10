// Owner decision 2026-12-10 (option «г»): e2e on main runs at most once an hour, and only when app code changed since
// the last successful e2e-main run. This file tests the decision (lib/e2e-main.mjs); the workflow is in e2e-main.test.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { e2eMainNeeded } from '../lib/ci-paths.mjs';
import { baselines, decide } from '../lib/e2e-main.mjs';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

test('e2eMainNeeded: app code, packages, manifests, build config, specs and the pipeline need e2e', () => {
  for (const f of [
    'apps/web/src/routes/Settings.tsx',
    'apps/api/src/x.ts',
    'packages/ui/src/styles/shell.css',
    'apps/web/e2e/auth.spec.ts',
    'apps/web/package.json',
    'pnpm-lock.yaml',
    'package.json',
    'tsconfig.base.json',
    'apps/web/vite.config.ts',
    '.github/workflows/e2e-main.yml',
    'tools/pr-rules/lib/ci-paths.mjs',
    'some-new-root-file.json', // fail closed on an unknown path
  ]) {
    assert.equal(e2eMainNeeded([f]), true, f);
  }
});

test('e2eMainNeeded: documents, design, agent rules, infrastructure and repository tools do not', () => {
  for (const f of [
    'docs/plans/wave-5.md',
    'docs/decisions/log/2026-12-10-x.md',
    'design/x.png',
    '.claude/skills/x/SKILL.md',
    'AGENTS.md',
    'infra/start/network.tf',
    'tools/req-check/index.mjs',
    'eslint.config.js',
    '.prettierrc.json',
  ]) {
    assert.equal(e2eMainNeeded([f]), false, f);
  }
  assert.equal(e2eMainNeeded([]), false);
  assert.equal(e2eMainNeeded(['docs/x.md', 'tools/x.mjs', 'apps/web/src/a.tsx']), true);
  assert.equal(e2eMainNeeded(['docs/x.md', 'tools/x.mjs']), false);
});

test('decide: workflow_dispatch always runs', () => {
  const d = decide({ eventName: 'workflow_dispatch', lastGreen: A, tested: A, files: [] });
  assert.equal(d.run, true);
  assert.equal(d.base, A);
});

test('decide: no previous e2e run runs, with an empty base', () => {
  const d = decide({ eventName: 'schedule', files: [] });
  assert.equal(d.run, true);
  assert.equal(d.base, '');
});

test('decide: a diff that cannot be computed runs (fail closed)', () => {
  const d = decide({ eventName: 'schedule', lastGreen: A, tested: B, files: undefined });
  assert.equal(d.run, true);
  assert.equal(d.base, A);
});

test('decide: a docs-only diff skips, an app diff runs, an empty diff skips', () => {
  const at = (files) => decide({ eventName: 'schedule', lastGreen: A, tested: A, files });
  assert.equal(at(['docs/x.md', 'tools/x.mjs']).run, false);
  assert.equal(at([]).run, false);
  assert.equal(at(['docs/x.md', 'apps/web/src/a.tsx']).run, true);
  assert.equal(at(['pnpm-lock.yaml']).run, true);
});

test('decide: red main, unchanged since the last (failed) e2e run, skips; the alert range still starts at the last green SHA', () => {
  const d = decide({ eventName: 'schedule', lastGreen: A, tested: B, files: [] });
  assert.equal(d.run, false);
  assert.equal(d.base, A);
  // docs-only commits after the failed run do not re-run it either; an app commit does (a fix or a new break)
  assert.equal(decide({ eventName: 'schedule', lastGreen: A, tested: B, files: ['docs/x.md'] }).run, false);
  const next = decide({ eventName: 'schedule', lastGreen: A, tested: B, files: ['apps/api/src/x.ts'] });
  assert.equal(next.run, true);
  assert.equal(next.base, A);
});

const run = (id, sha) => ({ id, head_sha: sha });
const job = (conclusion) => [{ name: 'decide', conclusion: 'success' }, { name: 'e2e', conclusion }];
const fakeGh = (runs, jobsByRun) => ({
  get: async (path) => {
    if (path.includes('/actions/workflows/e2e-main.yml/runs')) {
      assert.match(path, /branch=main/);
      assert.match(path, /status=completed/);
      return { workflow_runs: runs };
    }
    const m = /\/actions\/runs\/(\d+)\/jobs/.exec(path);
    return { jobs: jobsByRun[m[1]] ?? [] };
  },
});

test('baselines: a run that skipped e2e is no baseline; the newest green run is found', async () => {
  const gh = fakeGh([run(3, A), run(2, B)], { 3: job('skipped'), 2: job('success') });
  assert.deepEqual(await baselines(gh, { currentRunId: '9' }), { green: B, tested: B });
});

test('baselines: a failed e2e run is the tested baseline, the green one is the older run', async () => {
  const C = 'c'.repeat(40);
  const gh = fakeGh([run(4, A), run(3, B), run(2, C)], { 4: job('skipped'), 3: job('failure'), 2: job('success') });
  assert.deepEqual(await baselines(gh, { currentRunId: '9' }), { green: C, tested: B });
});

test('baselines: only failed and cancelled runs give a tested SHA and no green one; a cancelled e2e tested nothing', async () => {
  const gh = fakeGh([run(3, A), run(2, B)], { 3: job('cancelled'), 2: job('failure') });
  assert.deepEqual(await baselines(gh, { currentRunId: '9' }), { tested: B });
});

test('baselines: the current run is ignored; none found gives nothing', async () => {
  const gh = fakeGh([run(9, A)], { 9: job('success') });
  assert.deepEqual({ ...(await baselines(gh, { currentRunId: '9' })) }, { tested: undefined });
  assert.deepEqual({ ...(await baselines(fakeGh([], {}), { currentRunId: '9' })) }, { tested: undefined });
});
