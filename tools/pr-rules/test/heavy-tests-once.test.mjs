// Owner 2026-12-21 (docs/decisions/log/2026-12-21-owner-heavy-tests-once.md): the integration shards of `api` and `e2e`
// run once per PR, when it is marked ready, and no merge tool takes a head whose heavy tests have not run as green.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { HEAVY_DEFERRED_JOB, heavyDeferred } from '../lib/ci-paths.mjs';
import { ciVerdict, waitCi } from '../lib/merge-ready.mjs';
import { jobNames } from '../lib/workflows.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/pr-checks.yml'), 'utf8');
const job = (name) => new RegExp(`^ {2}${name}:\\n((?: {4,}.*\\n|\\s*\\n)*)`, 'm').exec(wf)?.[1] ?? '';
const SHA = 'a'.repeat(40);
const run = (id, name, conclusion = 'success', status = 'completed') => ({ id, name, status, conclusion, check_suite: { id: 1 + Math.floor(id / 10) }, app: { id: 15368 }, started_at: new Date(Date.UTC(2026, 11, 21, 10, 0, id)).toISOString() });
const draftRun = [run(1, 'changes'), run(2, HEAVY_DEFERRED_JOB), run(3, 'api ${{ matrix.part }}', 'skipped'), run(4, 'e2e', 'skipped'), run(5, 'web'), run(6, 'api')];
const fullRun = [run(11, 'changes'), run(12, HEAVY_DEFERRED_JOB, 'skipped'), run(13, 'api integration 1/5'), run(14, 'e2e'), run(15, 'web'), run(16, 'api')];

test('pr-checks.yml: «ready for review» starts a run, and only the heavy jobs, the gate and the marker read `deferred`', () => {
  assert.match(wf, /^on:\n {2}pull_request:\n {4}types: \[opened, synchronize, reopened, ready_for_review\]/m);
  assert.match(job('changes'), /^ {6}deferred: \$\{\{ steps\.paths\.outputs\.deferred \}\}$/m);
  const readers = [...wf.matchAll(/^ {2}([\w-]+):\n((?: {4,}.*\n|\s*\n)*)/gm)].filter((m) => /outputs\.deferred/.test(m[2])).map((m) => m[1]);
  assert.deepEqual(readers, ['changes', HEAVY_DEFERRED_JOB, 'api-integration', 'api', 'e2e-parts', 'e2e']);
  const marker = job(HEAVY_DEFERRED_JOB);
  assert.match(marker, /^ {4}if: \$\{\{ needs\.changes\.outputs\.deferred == 'true' \}\}$/m);
  assert.doesNotMatch(marker, /^ {4}name:/m); // the check run is named by the key, which the merge tools look for
  assert.ok(!jobNames(wf).includes(HEAVY_DEFERRED_JOB));
});

test('heavyDeferred: anything unknown runs the tests now', () => {
  const pr = { draft: true, head: { ref: 'x', repo: { id: 1 } }, base: { repo: { id: 1 } } };
  assert.equal(heavyDeferred({ event: pr, live: pr, needed: true }), true);
  for (const o of [{ needed: false }, { needed: undefined }, { live: undefined }, { event: undefined }, { live: { ...pr, draft: 'true' } }, { live: { ...pr, head: undefined } }]) {
    assert.equal(heavyDeferred({ event: pr, live: pr, needed: true, ...o }), false, JSON.stringify(o));
  }
});

test('ciVerdict: a draft head with every other check green is not finished, with any option', () => {
  for (const o of [{}, { acceptCancelled: true }, { acceptSuperseded: true }]) {
    const v = ciVerdict(draftRun, SHA, o);
    assert.deepEqual([v.done, v.ok, v.deferred], [false, false, true]);
    assert.match(v.text, /heavy tests deferred/);
  }
  // red stays red, so the author sees it before «ready»
  const red = ciVerdict([...draftRun.slice(0, 5), run(6, 'api', 'failure')], SHA);
  assert.deepEqual([red.done, red.ok], [true, false]);
});

test('ciVerdict: the full run after «ready» decides; until its own `api` is there the head is not finished', () => {
  assert.equal(ciVerdict([...draftRun, ...fullRun], SHA).ok, true);
  const early = ciVerdict([...draftRun, ...fullRun.slice(0, 2)], SHA);
  assert.deepEqual([early.done, early.ok], [false, false]);
  const failed = [...draftRun, ...fullRun.slice(0, 2), run(13, 'api integration 1/5', 'failure'), run(14, 'e2e'), run(15, 'web'), run(16, 'api', 'failure')];
  assert.deepEqual([ciVerdict(failed, SHA).done, ciVerdict(failed, SHA).ok], [true, false]);
  // the draft's marker was cancelled by the full run: no lasting red
  const cancelled = [run(1, 'changes'), run(2, HEAVY_DEFERRED_JOB, 'cancelled'), ...fullRun];
  assert.equal(ciVerdict(cancelled, SHA).ok, true);
  // a PR that was never a draft: the marker is only skipped
  assert.equal(ciVerdict(fullRun, SHA).ok, true);
});

test('--wait: a draft with deferred tests has nothing left to run; once ready it waits for the full run', async () => {
  const wait = async (draft, answers) => {
    let sleeps = 0;
    const gh = async ([p]) => (/\/pulls\/7$/.test(p) ? JSON.stringify({ draft, head: { sha: SHA } }) : JSON.stringify([{ check_runs: answers.length > 1 ? answers.shift() : answers[0] }]));
    await waitCi([7], { gh, sleep: async () => { if (++sleeps > 5) throw new Error('endless'); } });
    return sleeps;
  };
  assert.equal(await wait(true, [draftRun]), 0);
  assert.equal(await wait(false, [draftRun, [...draftRun, ...fullRun]]), 1);
});

test('tools/lead/ml.sh: the latest marker keeps the head open unless it is skipped', (t) => {
  if (spawnSync('jq', ['--version']).status !== 0) return t.skip('jq is not installed');
  const filter = /--jq '(\[\.check_runs\[\]\|\{n:[^']*)'/.exec(fs.readFileSync(path.join(ROOT, 'tools/lead/ml.sh'), 'utf8'))?.[1];
  assert.ok(filter);
  const open = (runs) => {
    const r = spawnSync('jq', ['-r', filter], { input: JSON.stringify({ check_runs: runs }), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  assert.equal(open(draftRun), `${HEAVY_DEFERRED_JOB} completed success`);
  assert.equal(open([...draftRun, ...fullRun]), '');
});
