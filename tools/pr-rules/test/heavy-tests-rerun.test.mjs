// After #2175 a partial re-run («re-run failed jobs») kept a green head «not finished» for ever (#2184): GitHub gives every
// job of the workflow run a new check run id, in any order, so ids of two jobs of one run say nothing about their order.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HEAVY_DEFERRED_JOB as MARK, heavyState } from '../lib/ci-paths.mjs';
import { ciVerdict } from '../lib/merge-ready.mjs';

const SHA = '95d0328585dcbdbaa0f73955a20f358fd44d3a62';
const RAW = 'api ${{ matrix.part }}';
const OPTIONS = [{}, { acceptCancelled: true }, { acceptCancelled: true, acceptSuperseded: true }];
const run = (suite, id, name, conclusion = 'success', started = '03:20:00') => ({ id, name, status: conclusion === null ? 'in_progress' : 'completed', conclusion, app: { id: 15368 }, check_suite: suite === null ? null : { id: suite }, started_at: `2026-12-22T${started}Z` });
const verdicts = (runs) => OPTIONS.map((o) => { const v = ciVerdict(runs, SHA, o); return [v.done, v.ok]; });
const all = (runs, done, ok, message) => assert.deepEqual(verdicts(runs), OPTIONS.map(() => [done, ok]), message);

// The real check runs of #2184: the draft's workflow run, and the second attempt of the full one.
const DRAFT = 137672398545;
const FULL = 137685357737;
const draft = [
  run(DRAFT, 157310095328, 'changes', 'success', '02:55:20'), run(DRAFT, 157314577852, MARK, 'success', '03:06:09'),
  run(DRAFT, 157314577887, 'web', 'success', '03:08:00'), run(DRAFT, 157314579894, RAW, 'skipped', '02:55:31'),
  run(DRAFT, 157314581359, 'e2e', 'skipped', '02:55:31'), run(DRAFT, 157323506702, 'api', 'success', '03:15:34'),
];
const attempt2 = [
  run(FULL, 157340081126, 'e2e', 'success', '03:47:43'), run(FULL, 157340082328, 'changes'), run(FULL, 157340083565, 'web'),
  run(FULL, 157340083595, 'api integration 3/5'), run(FULL, 157340083615, 'api integration 2/5'), run(FULL, 157340084194, 'api integration 5/5'),
  run(FULL, 157340084325, 'api integration 4/5'), run(FULL, 157340084326, 'api', 'success', '03:46:24'),
  run(FULL, 157340146228, MARK, 'skipped', '03:47:02'), run(FULL, 157340161236, 'api integration 1/5'),
];
const without = (runs, ...names) => runs.filter((r) => !names.includes(r.name));
const change = (runs, name, conclusion) => runs.map((r) => (r.name === name ? { ...r, conclusion } : r));

test('#2184: a full run after the draft stays full after «re-run failed jobs», whatever the ids', () => {
  all([...draft, ...attempt2], true, true);
  all([...attempt2, ...draft].reverse(), true, true);
});

test('a partial re-run of the full run does not hide what is missing or red in it', () => {
  const shards = attempt2.filter((r) => /^api integration/.test(r.name)).map((r) => r.name);
  all([...draft, ...without(attempt2, 'api')], false, false, 'only the api of the draft');
  all([...draft, ...change(attempt2, 'api', 'skipped')], false, false, 'its api was skipped');
  all([...draft, ...without(attempt2, MARK)], false, false, 'no marker in the newer run');
  all([...draft, ...change(without(attempt2, ...shards), 'e2e', 'skipped')], false, false, 'no heavy job ran');
  all([...draft, ...change(attempt2, 'e2e', 'failure')], true, false, 'a red heavy job');
  all([...draft, ...change(attempt2, 'e2e', null).map((r) => (r.conclusion === null ? { ...r, status: 'in_progress' } : r))], false, false, 'still running');
});

test('a heavy job and an api of different workflow runs are no full run', () => {
  const other = [run(FULL + 1, 157350000001, MARK, 'skipped'), run(FULL + 1, 157350000002, 'e2e', 'skipped'), run(FULL + 1, 157350000003, 'api')];
  all([...draft, ...without(attempt2, 'api'), ...other], false, false);
});

test('a partial re-run of the draft run after the full run does not defer the head again', () => {
  // its jobs keep the answer «deferred»: the marker succeeds and the heavy jobs are skipped, under the highest ids
  const again = draft.map((r, i) => ({ ...r, id: 157360000000 + i, started_at: '2026-12-22T04:00:00Z' }));
  all([...again, ...attempt2], true, true);
  all(again, false, false);
  assert.equal(ciVerdict(again, SHA).deferred, true);
});

test('a full re-run of the draft run once the PR is ready runs the heavy tests in the same workflow run', () => {
  const rerun = attempt2.map((r) => ({ ...r, check_suite: { id: DRAFT } }));
  all(rerun, true, true);
  // both attempts listed (filter=all, the daily check): the later one decides, in both directions
  assert.equal(heavyState([...draft, ...rerun]), 'ran');
  assert.equal(heavyState([...rerun, ...draft.map((r) => ({ ...r, id: r.id + 1e9 }))]), 'deferred');
  assert.equal(heavyState([...draft, ...without(rerun, 'e2e', ...rerun.map((r) => r.name).filter((n) => /^api integration/.test(n)))]), 'unfinished');
});

test('a cancelled full run is no proof; a later full one, or a re-run of the cancelled jobs, is', () => {
  const cancelled = change(change(change(attempt2, 'e2e', 'cancelled'), 'api integration 3/5', 'cancelled'), 'api', 'cancelled');
  for (const o of OPTIONS) assert.equal(ciVerdict([...draft, ...cancelled], SHA, o).ok, false);
  // cancelled before the heavy jobs started: they and the gate are skipped, and nothing is red
  const early = [run(FULL, 1.5732e11, 'changes'), run(FULL, 1.5732e11 + 1, MARK, 'skipped'), run(FULL, 1.5732e11 + 2, RAW, 'skipped'), run(FULL, 1.5732e11 + 3, 'e2e', 'skipped'), run(FULL, 1.5732e11 + 4, 'api', 'skipped')];
  all([...draft, ...early], false, false);
  assert.equal(heavyState([...draft, ...cancelled]), 'unfinished');
  assert.equal(heavyState([...draft, ...cancelled, ...attempt2.map((r) => ({ ...r, id: r.id + 1e9 }))]), 'ran');
  assert.equal(heavyState([...draft, ...cancelled, ...attempt2.map((r) => ({ ...r, id: r.id + 1e9, check_suite: { id: FULL + 5 } }))]), 'ran');
});

test('back to a draft: a run that put the tests off after the full one defers the head until a newer full run', () => {
  const back = draft.map((r, i) => ({ ...r, id: 157370000000 + i, check_suite: { id: FULL + 10 } }));
  all([...draft, ...attempt2, ...back], false, false);
  assert.equal(ciVerdict([...draft, ...attempt2, ...back], SHA).deferred, true);
  // a re-run of the older full run gets higher ids and still does not answer for the newer deferral
  all([...draft, ...back, ...attempt2.map((r) => ({ ...r, id: r.id + 1e9 }))], false, false);
  all([...draft, ...attempt2, ...back, ...attempt2.map((r) => ({ ...r, id: r.id + 1e9, check_suite: { id: FULL + 20 } }))], true, true);
});

test('fail closed: without a suite id a put-off run is the newest and a full run is no proof', () => {
  const bare = (runs, check_suite) => runs.map((r) => ({ ...r, check_suite }));
  for (const none of [null, undefined, {}, { id: null }, { id: String(FULL) }]) {
    all([...bare(draft, none), ...attempt2], false, false, JSON.stringify(none));
    all([...draft, ...bare(attempt2, none)], false, false, JSON.stringify(none));
    all([...bare(draft, none), ...bare(attempt2, none)], false, false, JSON.stringify(none));
  }
});
