// Створено: 2026-12-13
// sec1690: the merge-gate re-run rule (PRC-02) never turns red into green across PRs sharing a head, another PR
// event, a security job, another app or a cancelled run of another source.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ciVerdict } from '../lib/merge-ready.mjs';

const A = 'd'.repeat(40);
const APP = { id: 15368 };
const GATE = '.github/workflows/merge-gate.yml';
const T0 = '2026-12-13T10:00:00Z';
const T1 = '2026-12-13T10:05:00Z';
const run = (name, conclusion, suite, app = APP) => ({ name, status: 'completed', conclusion, started_at: T0, app, check_suite: { id: suite } });
const wf = (event, created, branch = 'feature', repo = 1, path = GATE) => ({ path, source: `${event}|${repo}|${branch}`, created: Date.parse(created) });
const verdict = (runs, entries) => ciVerdict(runs, A, { acceptSuperseded: true, workflows: new Map(entries) });

test('sec1690: two PRs on one head (sec1563 r3: no source on either run) replace nothing, even for merge-gate', () => {
  const runs = [run('merge-gate', 'failure', 1), run('merge-gate', 'success', 2)];
  const nosrc = (created) => ({ path: GATE, source: undefined, created: Date.parse(created) });
  assert.equal(verdict(runs, [[1, nosrc(T0)], [2, nosrc(T1)]]).ok, false);
});

test('sec1690: a pull_request_target or pull_request_review_comment success does not replace a merge-gate failure', () => {
  const runs = [run('merge-gate', 'failure', 1), run('merge-gate', 'success', 2)];
  assert.equal(verdict(runs, [[1, wf('pull_request', T0)], [2, wf('pull_request_target', T1)]]).ok, false);
  assert.equal(verdict(runs, [[1, wf('pull_request', T0)], [2, wf('pull_request_review_comment', T1)]]).ok, false);
  assert.equal(verdict(runs, [[1, wf('pull_request_target', T0)], [2, wf('pull_request_review', T1)]]).ok, false);
});

test('sec1690: an equal-created cancelled merge-gate run is not replaced by a success of another branch or repository', () => {
  const runs = [run('merge-gate', 'cancelled', 1), run('merge-gate', 'success', 2)];
  assert.equal(verdict(runs, [[1, wf('pull_request_review', T0)], [2, wf('pull_request_review', T0, 'other')]]).ok, false);
  assert.equal(verdict(runs, [[1, wf('pull_request_review', T0)], [2, wf('pull_request_review', T0, 'feature', 2)]]).ok, false);
});

test('sec1690: the merge-gate rule needs the same app, and leaves security jobs of merge-gate.yml red (sec1027)', () => {
  assert.equal(verdict([run('merge-gate', 'failure', 1), run('merge-gate', 'success', 2, { id: 999 })], [[1, wf('pull_request', T0)], [2, wf('pull_request_review', T1)]]).ok, false);
  for (const name of ['secrets', 'security']) {
    assert.equal(verdict([run(name, 'failure', 1), run(name, 'success', 2)], [[1, wf('pull_request', T0)], [2, wf('pull_request_review', T1)]]).ok, false);
  }
});

test('sec1690: an equal-created success never replaces a timed_out merge-gate run; a missing created time replaces nothing', () => {
  assert.equal(verdict([run('merge-gate', 'timed_out', 1), run('merge-gate', 'success', 2)], [[1, wf('pull_request', T0)], [2, wf('pull_request_review', T0)]]).ok, false);
  const runs = [run('merge-gate', 'cancelled', 1), run('merge-gate', 'success', 2)];
  assert.equal(verdict(runs, [[1, { ...wf('pull_request', T0), created: NaN }], [2, { ...wf('pull_request_review', T1), created: NaN }]]).ok, false);
});

