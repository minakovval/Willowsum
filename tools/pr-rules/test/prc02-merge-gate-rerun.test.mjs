// Створено: 2026-12-13
// PRC-02: merge-gate runs on pull_request (red before the verdicts) and pull_request_review (green after); the later
// green run replaces the older red one (#1675, head cabc7eef); a cancelled run replaced by an equal-created success.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ciVerdict } from '../lib/merge-ready.mjs';

const A = 'c'.repeat(40);
const APP = { id: 15368 };
const GATE = '.github/workflows/merge-gate.yml';
const run = (name, conclusion, suite) => ({ name, status: 'completed', conclusion, started_at: '2026-12-13T10:00:00Z', app: APP, check_suite: { id: suite } });
const wf = (path, event, created, branch = 'feature', repo = 1) => ({ path, source: `${event}|${repo}|${branch}`, created: Date.parse(created) });
const verdict = (runs, entries, o = {}) => ciVerdict(runs, A, { acceptSuperseded: true, workflows: new Map(entries), ...o });

test('PRC-02 merge-gate: a later pull_request_review success replaces the older pull_request failure (#1675)', () => {
  const runs = [run('merge-gate', 'failure', 1), run('merge-gate', 'success', 2)];
  assert.equal(verdict(runs, [[1, wf(GATE, 'pull_request', '2026-12-13T10:00:00Z')], [2, wf(GATE, 'pull_request_review', '2026-12-13T10:05:00Z')]]).ok, true);
});

test('PRC-02 merge-gate: a later pull_request success replaces an older review-event cancelled run', () => {
  const runs = [run('merge-gate', 'cancelled', 1), run('merge-gate', 'success', 2)];
  assert.equal(verdict(runs, [[1, wf(GATE, 'pull_request_review', '2026-12-13T10:00:00Z')], [2, wf(GATE, 'pull_request', '2026-12-13T10:05:00Z')]]).ok, true);
});

test('PRC-02 merge-gate: two reviews at the same second: the cancelled run is replaced by the success of equal created', () => {
  const runs = [run('merge-gate', 'cancelled', 1), run('merge-gate', 'success', 2)];
  const w = [[1, wf(GATE, 'pull_request_review', '2026-12-13T10:00:00Z')], [2, wf(GATE, 'pull_request_review', '2026-12-13T10:00:00Z')]];
  assert.equal(verdict(runs, w).ok, true);
});

test('PRC-02 merge-gate: an equal created time does not replace a failure; an earlier success replaces nothing', () => {
  const eq = [[1, wf(GATE, 'pull_request_review', '2026-12-13T10:00:00Z')], [2, wf(GATE, 'pull_request_review', '2026-12-13T10:00:00Z')]];
  assert.equal(verdict([run('merge-gate', 'failure', 1), run('merge-gate', 'success', 2)], eq).ok, false);
  const early = [[1, wf(GATE, 'pull_request', '2026-12-13T10:05:00Z')], [2, wf(GATE, 'pull_request_review', '2026-12-13T10:00:00Z')]];
  assert.equal(verdict([run('merge-gate', 'failure', 1), run('merge-gate', 'success', 2)], early).ok, false);
  assert.equal(verdict([run('merge-gate', 'cancelled', 1), run('merge-gate', 'success', 2)], early).ok, false);
});

test('PRC-02 merge-gate: a success of another branch or head repository does not replace a failure', () => {
  const runs = [run('merge-gate', 'failure', 1), run('merge-gate', 'success', 2)];
  const t = '2026-12-13T10:05:00Z';
  assert.equal(verdict(runs, [[1, wf(GATE, 'pull_request', '2026-12-13T10:00:00Z')], [2, wf(GATE, 'pull_request_review', t, 'other')]]).ok, false);
  assert.equal(verdict(runs, [[1, wf(GATE, 'pull_request', '2026-12-13T10:00:00Z')], [2, wf(GATE, 'pull_request_review', t, 'feature', 2)]]).ok, false);
});

test('PRC-02 merge-gate: another workflow file, another check name, another event or a missing source replace nothing', () => {
  const t0 = '2026-12-13T10:00:00Z';
  const t = '2026-12-13T10:05:00Z';
  const other = '.github/workflows/other.yml';
  assert.equal(verdict([run('merge-gate', 'failure', 1), run('merge-gate', 'success', 2)], [[1, wf(GATE, 'pull_request', t0)], [2, wf(other, 'pull_request_review', t)]]).ok, false);
  assert.equal(verdict([run('merge-gate', 'failure', 1), run('merge-gate', 'success', 2)], [[1, wf(other, 'pull_request', t0)], [2, wf(GATE, 'pull_request_review', t)]]).ok, false);
  // another check name of merge-gate.yml and of another file with the review event
  assert.equal(verdict([run('traceability', 'failure', 1), run('traceability', 'success', 2)], [[1, wf('.github/workflows/pr-description.yml', 'pull_request', t0)], [2, wf('.github/workflows/pr-description.yml', 'pull_request_review', t)]]).ok, false);
  assert.equal(verdict([run('other-job', 'failure', 1), run('other-job', 'success', 2)], [[1, wf(GATE, 'pull_request', t0)], [2, wf(GATE, 'pull_request_review', t)]]).ok, false);
  // an event outside the two
  assert.equal(verdict([run('merge-gate', 'failure', 1), run('merge-gate', 'success', 2)], [[1, wf(GATE, 'pull_request', t0)], [2, wf(GATE, 'push', t)]]).ok, false);
  const nosrc = { path: GATE, source: undefined, created: Date.parse(t) };
  assert.equal(verdict([run('merge-gate', 'failure', 1), run('merge-gate', 'success', 2)], [[1, wf(GATE, 'pull_request', t0)], [2, nosrc]]).ok, false);
});

test('PRC-02 merge-gate: the rule needs acceptSuperseded (automerge: acceptCancelled alone changes nothing)', () => {
  const runs = [run('merge-gate', 'failure', 1), run('merge-gate', 'cancelled', 3), run('merge-gate', 'success', 2)];
  const w = [[1, wf(GATE, 'pull_request', '2026-12-13T10:00:00Z')], [3, wf(GATE, 'pull_request_review', '2026-12-13T10:05:00Z')], [2, wf(GATE, 'pull_request_review', '2026-12-13T10:05:00Z')]];
  assert.equal(ciVerdict(runs, A, { acceptCancelled: true, workflows: new Map(w) }).ok, false);
  assert.equal(verdict(runs, w).ok, true);
});
