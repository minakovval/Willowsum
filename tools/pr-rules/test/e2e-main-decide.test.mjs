// Owner decision 2026-12-10 (option «г»): e2e on main runs at most once an hour, and only when app code changed since
// the last successful e2e-main run. This file tests the decision (lib/e2e-main.mjs); the workflow is in e2e-main.test.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { e2eMainNeeded } from '../lib/ci-paths.mjs';
import { decide, lastGreenSha } from '../lib/e2e-main.mjs';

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
  const d = decide({ eventName: 'workflow_dispatch', lastGreen: A, files: [] });
  assert.equal(d.run, true);
  assert.equal(d.base, A);
});

test('decide: no previous green run runs, with an empty base', () => {
  const d = decide({ eventName: 'schedule', lastGreen: undefined, files: [] });
  assert.equal(d.run, true);
  assert.equal(d.base, '');
});

test('decide: a diff that cannot be computed runs (fail closed)', () => {
  const d = decide({ eventName: 'schedule', lastGreen: A, files: undefined });
  assert.equal(d.run, true);
  assert.equal(d.base, A);
});

test('decide: schedule runs only when app code changed since the last green run', () => {
  assert.equal(decide({ eventName: 'schedule', lastGreen: A, files: ['docs/x.md', 'tools/x.mjs'] }).run, false);
  assert.equal(decide({ eventName: 'schedule', lastGreen: A, files: [] }).run, false);
  assert.equal(decide({ eventName: 'schedule', lastGreen: A, files: ['docs/x.md', 'apps/web/src/a.tsx'] }).run, true);
  assert.equal(decide({ eventName: 'schedule', lastGreen: A, files: ['pnpm-lock.yaml'] }).run, true);
  assert.match(decide({ eventName: 'schedule', lastGreen: A, files: ['docs/x.md'] }).reason, /^\S.*/);
});

const run = (id, sha) => ({ id, head_sha: sha, conclusion: 'success' });
const fakeGh = (runs, jobsByRun) => ({
  get: async (path) => {
    if (path.includes('/actions/workflows/e2e-main.yml/runs')) {
      assert.match(path, /branch=main/);
      assert.match(path, /status=success/);
      return { workflow_runs: runs };
    }
    const m = /\/actions\/runs\/(\d+)\/jobs/.exec(path);
    return { jobs: jobsByRun[m[1]] ?? [] };
  },
});

test('lastGreenSha: the newest run whose e2e job succeeded (a run that skipped e2e is not a baseline)', async () => {
  const gh = fakeGh([run(3, A), run(2, B)], {
    3: [{ name: 'decide', conclusion: 'success' }, { name: 'e2e', conclusion: 'skipped' }],
    2: [{ name: 'decide', conclusion: 'success' }, { name: 'e2e', conclusion: 'success' }],
  });
  assert.equal(await lastGreenSha(gh, { currentRunId: '9' }), B);
});

test('lastGreenSha: the current run is ignored; none found gives undefined', async () => {
  const gh = fakeGh([run(9, A)], { 9: [{ name: 'e2e', conclusion: 'success' }] });
  assert.equal(await lastGreenSha(gh, { currentRunId: '9' }), undefined);
  assert.equal(await lastGreenSha(fakeGh([], {}), { currentRunId: '9' }), undefined);
});
