// Owner 2026-12-25 (docs/decisions/log/2026-12-25-owner-no-draft-wait.md): the full run after «Ready for review» starts
// at once, so it runs next to the draft's run of the same commit. The draft's run is the older check suite, but its jobs
// may start and finish later and have higher check run ids. It never answers for a red, unfinished or missing full run.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { test } from 'node:test';
import { HEAVY_DEFERRED_JOB as MARK } from '../lib/ci-paths.mjs';
import { evaluate } from '../lib/daily.mjs';
import { ciVerdict } from '../lib/merge-ready.mjs';
import { ciSummary } from '../../pipeline-status/lib.mjs';
import { checkGreen } from '../../release-build/lib.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const SHA = 'a'.repeat(40);
const RAW = 'api ${{ matrix.part }}';
const DRAFT = 100;
const FULL = 200;
const OPTIONS = [{}, { acceptCancelled: true }, { acceptSuperseded: true }, { acceptCancelled: true, acceptSuperseded: true }];
const JOBS = ['requirements', 'changes', 'web', 'api', 'e2e'];
const clock = (minute) => `2026-12-26T09:${String(minute).padStart(2, '0')}:00Z`;

/** One workflow run: ids from `id`, every job started at `start` and completed at `end` (minutes). */
function suite(suiteId, id, start, end, jobs, over = {}) {
  return jobs.map(([name, conclusion], i) => {
    const c = name in over ? over[name] : conclusion;
    return { id: id + i, name, app: { id: 15368, slug: 'github-actions' }, check_suite: { id: suiteId }, status: c === null ? 'in_progress' : 'completed', conclusion: c, started_at: clock(start), completed_at: c === null ? null : clock(end) };
  });
}
const FULL_JOBS = [['requirements', 'success'], ['changes', 'success'], ['web', 'success'], [MARK, 'skipped'], ['api integration 1/5', 'success'], ['e2e', 'success'], ['api', 'success']];
const DRAFT_JOBS = [['requirements', 'success'], ['changes', 'success'], ['web', 'success'], [MARK, 'success'], [RAW, 'skipped'], ['e2e', 'skipped'], ['api', 'success']];
/** The full run: the newer suite, but the older check runs. */
const full = (over) => suite(FULL, 1000, 10, 30, FULL_JOBS, over);
/** The draft's run of the same commit: the older suite, its jobs later and with higher ids. */
const draft = (over) => suite(DRAFT, 2000, 20, 40, DRAFT_JOBS, over);

// The daily check reads the app slug as a string.
const daily = (runs) =>
  evaluate({ now: '2026-12-26T12:00:00Z', window: { since: '2026-12-25T11:00:00Z', until: '2026-12-26T12:00:00Z' }, owner: 'o', main: { name: 'main', head: 'c'.repeat(40) }, activities: [], commits: [], branches: [], pulls: [{ number: 90, title: 'CICD-02: x', merged_at: '2026-12-26T10:00:00Z', base_ref: 'main', head_sha: SHA, labels: [], reviews: [], comments: [], files: [{ filename: 'apps/api/src/main.ts', status: 'modified' }], checkRuns: runs.map((r) => ({ ...r, app: r.app.slug })), requiredJobs: JOBS }] })
    .findings.map((f) => f.message)
    .filter((m) => m.startsWith('CI не зелений'));
/** Workflow runs as `ciOn` reads them: the draft's event is the older one. */
const workflows = new Map([[DRAFT, { path: '.github/workflows/pr-checks.yml', source: 'pull_request|1|b', created: 1 }], [FULL, { path: '.github/workflows/pr-checks.yml', source: 'pull_request|1|b', created: 2 }]]);
const ok = (runs, o) => ciVerdict(runs, SHA, { ...o, workflows }).ok;

test('both runs green: every tool takes the head', () => {
  const runs = [...full(), ...draft()];
  for (const o of OPTIONS) assert.equal(ok(runs, o), true);
  assert.deepEqual(daily(runs), []);
  assert.equal(ciSummary(runs).state, 'green');
  assert.equal(checkGreen(runs, JOBS).ok, true);
});

test('a red full run stays red whatever the draft run says later', () => {
  for (const job of ['api', 'e2e', 'web', 'api integration 1/5']) {
    const runs = [...full({ [job]: 'failure', ...(job === 'api integration 1/5' ? { api: 'failure' } : {}) }), ...draft()];
    for (const o of OPTIONS) assert.equal(ok(runs, o), false, job);
    assert.equal(daily(runs).length, 1, `daily: ${job}`);
    assert.match(daily(runs)[0], /failure/, `daily: ${job}`);
    assert.equal(ciSummary(runs).state, 'red', `status: ${job}`);
    assert.equal(checkGreen(runs, JOBS).ok, false, `release: ${job}`);
  }
});

test('a cancelled job of the full run (a timeout) is not replaced by the draft run’s success', () => {
  for (const job of ['api', 'web', 'requirements']) {
    const runs = [...full({ [job]: 'cancelled' }), ...draft()];
    for (const o of OPTIONS) assert.equal(ok(runs, o), false, job);
    assert.equal(daily(runs).length, 1, `daily: ${job}`);
    assert.equal(ciSummary(runs).state, 'red', `status: ${job}`);
    assert.equal(checkGreen(runs, JOBS).ok, false, `release: ${job}`);
  }
});

test('a cancelled draft job is still replaced by the full run’s success', () => {
  // The full run is the newer suite; here it also starts later.
  const runs = [...suite(DRAFT, 1000, 10, 30, DRAFT_JOBS, { web: 'cancelled' }), ...suite(FULL, 2000, 20, 40, FULL_JOBS)];
  assert.equal(ok(runs, { acceptCancelled: true }), true);
  assert.equal(ok(runs, { acceptSuperseded: true }), true);
  assert.deepEqual(daily(runs), []);
  assert.equal(ciSummary(runs).state, 'green');
});

test('the full run unfinished at the merge is a violation, though the draft run has a green job of the same name', () => {
  for (const job of ['web', 'requirements', 'e2e', 'api']) {
    const runs = [...full({ [job]: null }), ...draft()];
    for (const o of OPTIONS) assert.equal(ok(runs, o), false, job);
    assert.equal(daily(runs).length, 1, `daily: ${job}`);
    assert.match(daily(runs)[0], new RegExp(`${job}: `), `daily: ${job}`);
    assert.equal(checkGreen(runs, JOBS).ok, false, `release: ${job}`);
  }
});

test('the full run missing: the draft run alone, finished or not, is never green', () => {
  for (const runs of [draft(), draft({ web: null })]) {
    for (const o of OPTIONS) assert.equal(ok(runs, o), false);
    assert.equal(daily(runs).length, 1);
    assert.equal(checkGreen(runs, JOBS).ok, false);
  }
});

test('the draft run still going: merge tools wait; the daily check decides by the finished full run', () => {
  for (const over of [{ web: null }, { requirements: null }, { api: null }]) {
    const runs = [...full(), ...draft(over)];
    for (const o of OPTIONS) assert.deepEqual([ciVerdict(runs, SHA, { ...o, workflows }).done, ok(runs, o)], [false, false]);
    assert.deepEqual(daily(runs), [], JSON.stringify(over));
  }
});

test('a re-run of the draft run once ready (heavy tests, older suite, highest ids) does not hide a red full run', () => {
  const rerun = suite(DRAFT, 3000, 40, 50, FULL_JOBS);
  for (const job of ['api', 'e2e']) {
    const runs = [...full({ [job]: 'failure' }), ...draft(), ...rerun];
    for (const o of OPTIONS) assert.equal(ok(runs, o), false, job);
    assert.equal(daily(runs).length, 1, `daily: ${job}`);
    assert.equal(ciSummary(runs).state, 'red', `status: ${job}`);
    assert.equal(checkGreen(runs, JOBS).ok, false, `release: ${job}`);
  }
});

test('pr-checks.yml: draft and ready runs have their own concurrency groups; a push still cancels within its group', () => {
  const wf = fs.readFileSync(`${ROOT}.github/workflows/pr-checks.yml`, 'utf8');
  const block = /^concurrency:\n((?: {2}.*\n)*)/m.exec(wf)[1].replace(/^ *#.*\n/gm, '');
  assert.equal(block, "  group: pr-checks-${{ github.event.pull_request.number }}-${{ github.event.pull_request.draft && 'draft' || 'ready' }}\n  cancel-in-progress: ${{ github.event.action != 'ready_for_review' }}\n");
});

test('tools/lead/ml.sh: waits on the newer workflow run and on anything still going, whatever the start times', (t) => {
  if (spawnSync('jq', ['--version']).status !== 0) return t.skip('jq is not installed');
  const filter = /--jq '(\[\.check_runs\[\]\|\{n:[^']*)'/.exec(fs.readFileSync(`${ROOT}tools/lead/ml.sh`, 'utf8'))[1];
  const open = (runs) => {
    const r = spawnSync('jq', ['-r', filter], { input: JSON.stringify({ check_runs: runs }), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  // The draft's marker started after the full run's: it must not keep the head «deferred» for ever.
  assert.equal(open([...full(), ...draft()]), '');
  assert.equal(open([...full({ web: 'failure' }), ...draft()]), 'web completed failure');
  assert.equal(open([...full({ web: null }), ...draft()]), 'web in_progress null');
  assert.equal(open([...full(), ...draft({ web: null })]), 'web in_progress null');
  assert.match(open(draft()), new RegExp(`^${MARK} completed success$`));
});
