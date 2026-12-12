// Створено: 2026-12-11
// sec1563 (security review of #1563, PRC-02): a failed run is replaced only by a success of the same job from the same
// workflow file and a later event. Ordering by the attempt's started_at let a re-run of an old event (old PR body) clear
// a failure on the current body; a job with the same name in another workflow could clear a real failure.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ciOn, ciVerdict } from '../lib/merge-ready.mjs';

const A = 'a'.repeat(40);
const APP = { id: 15368 };
const DESC = '.github/workflows/pr-description.yml';
const CHECKS = '.github/workflows/pr-checks.yml';
const run = (name, conclusion, started_at, suite) => ({ name, status: 'completed', conclusion, started_at, app: APP, check_suite: { id: suite } });
const wfs = (entries) => new Map(entries.map(([suite, path, created]) => [suite, { path, source: SRC, created: Date.parse(created) }]));
const SRC = 'pull_request|1|feature';
const ONE_PR = [{ number: 7, head: { ref: 'feature', repo: { id: 1 } } }];
const opts = (workflows) => [{ acceptSuperseded: true, workflows }]; // sec1575: acceptCancelled alone does not turn the rule on

test('sec1563: a re-run of an older event that succeeds does not clear a failure of a newer event', () => {
  const workflows = wfs([[1, DESC, '2026-12-11T09:00:00Z'], [3, DESC, '2026-12-11T09:30:00Z']]);
  const runs = [run('traceability', 'failure', '2026-12-11T09:31:00Z', 3), run('traceability', 'success', '2026-12-11T11:00:00Z', 1)];
  for (const o of opts(workflows)) assert.equal(ciVerdict(runs, A, o).ok, false);
});

test('sec1563: a newer event that succeeds clears a re-run of an older event that failed later (the #1563 case, live data of e2bd7d3)', () => {
  const workflows = wfs([[132112486178, DESC, '2026-12-11T20:26:24Z'], [132112753150, DESC, '2026-12-11T20:26:59Z'], [132113033885, DESC, '2026-12-11T20:27:35Z']]);
  const runs = [
    run('traceability', 'failure', '2026-12-11T20:51:29Z', 132112486178),
    run('traceability', 'success', '2026-12-11T20:49:26Z', 132112753150),
    run('traceability', 'success', '2026-12-11T20:29:18Z', 132113033885),
  ];
  for (const o of opts(workflows)) assert.equal(ciVerdict(runs, A, o).ok, true);
});

test('sec1563: a job with the same name in another workflow file never replaces a failure', () => {
  const workflows = wfs([[5, CHECKS, '2026-12-11T09:00:00Z'], [9, '.github/workflows/other.yml', '2026-12-11T09:10:00Z']]);
  const runs = [run('api checks', 'failure', '2026-12-11T09:01:00Z', 5), run('api checks', 'success', '2026-12-11T09:20:00Z', 9)];
  for (const o of opts(workflows)) assert.equal(ciVerdict(runs, A, o).ok, false);
});

test('sec1563: two jobs with one name in the same workflow run (same check suite) never replace each other', () => {
  const workflows = wfs([[5, CHECKS, '2026-12-11T09:00:00Z']]);
  const runs = [run('api checks', 'failure', '2026-12-11T09:01:00Z', 5), run('api checks', 'success', '2026-12-11T09:20:00Z', 5)];
  for (const o of opts(workflows)) assert.equal(ciVerdict(runs, A, o).ok, false);
});

test('sec1563: without the workflow runs (unknown suite, no map, missing created_at) a failure stays red', () => {
  const runs = [run('traceability', 'failure', '2026-12-11T09:01:00Z', 1), run('traceability', 'success', '2026-12-11T09:40:00Z', 3)];
  for (const workflows of [new Map(), undefined, wfs([[1, DESC, '2026-12-11T09:00:00Z']]), wfs([[1, DESC, 'x'], [3, DESC, '2026-12-11T09:30:00Z']])]) {
    for (const o of opts(workflows)) assert.equal(ciVerdict(runs, A, o).ok, false);
  }
});

test('sec1563: ciOn reads the workflow runs of the head; a failed read replaces nothing', async () => {
  const runs = [run('traceability', 'failure', '2026-12-11T09:01:00Z', 1), run('traceability', 'success', '2026-12-11T09:40:00Z', 3)];
  const wr = [{ workflow_runs: [{ check_suite_id: 1, path: DESC, created_at: '2026-12-11T09:00:00Z', head_sha: A, event: 'pull_request', head_branch: 'feature', head_repository: { id: 1, owner: { login: 'o' } } }, { check_suite_id: 3, path: DESC, created_at: '2026-12-11T09:30:00Z', head_sha: A, event: 'pull_request', head_branch: 'feature', head_repository: { id: 1, owner: { login: 'o' } } }] }];
  const gh = (fail) => async (args) => {
    if (/check-runs/.test(args[0])) return JSON.stringify([{ check_runs: runs }]);
    if (/actions\/runs\?head_sha=/.test(args[0])) { if (fail) throw new Error('HTTP 500'); return JSON.stringify(wr); }
    if (/pulls\?state=all/.test(args[0])) return JSON.stringify([ONE_PR]);
    throw new Error(`unexpected ${args[0]}`);
  };
  assert.equal((await ciOn(gh(false), A, { acceptSuperseded: true })).ok, true);
  assert.equal((await ciOn(gh(true), A, { acceptSuperseded: true })).ok, false);
  assert.equal((await ciOn(gh(false), A, {})).ok, false);
});

test('sec1563: a workflow run of another head in the answer is ignored', async () => {
  const runs = [run('traceability', 'failure', '2026-12-11T09:01:00Z', 1), run('traceability', 'success', '2026-12-11T09:40:00Z', 3)];
  const wr = [{ workflow_runs: [{ check_suite_id: 1, path: DESC, created_at: '2026-12-11T09:00:00Z', head_sha: A, event: 'pull_request', head_branch: 'feature', head_repository: { id: 1, owner: { login: 'o' } } }, { check_suite_id: 3, path: DESC, created_at: '2026-12-11T09:30:00Z', head_sha: 'b'.repeat(40) }] }];
  const gh = async (args) => (/check-runs/.test(args[0]) ? JSON.stringify([{ check_runs: runs }]) : JSON.stringify(wr));
  assert.equal((await ciOn(gh, A, { acceptSuperseded: true })).ok, false);
});

test('sec1563 r2: a later success of another PR on the same commit (a fork, another branch) never replaces a failure', async () => {
  const runs = [run('traceability', 'failure', '2026-12-11T09:01:00Z', 1), run('traceability', 'success', '2026-12-11T09:40:00Z', 3)];
  const mine = { check_suite_id: 1, path: DESC, created_at: '2026-12-11T09:00:00Z', head_sha: A, event: 'pull_request', head_branch: 'feature', head_repository: { id: 1, owner: { login: 'o' } } };
  const later = (o) => ({ check_suite_id: 3, path: DESC, created_at: '2026-12-11T09:30:00Z', head_sha: A, event: 'pull_request', head_branch: 'feature', head_repository: { id: 1, owner: { login: 'o' } }, ...o });
  // one PR per head (the fork `f` is repository 2), so each run has its own source and only the source match decides
  const pullsFor = (u) => { const [login, ref] = decodeURIComponent(/head=([^&]+)/.exec(u)[1]).split(':'); return JSON.stringify([[{ number: 7, head: { ref, repo: { id: login === 'f' ? 2 : 1 } } }]]); };
  const gh = (other) => async (args) => (/check-runs/.test(args[0]) ? JSON.stringify([{ check_runs: runs }]) : /pulls\?state=all/.test(args[0]) ? pullsFor(args[0]) : JSON.stringify([{ workflow_runs: [mine, other] }]));
  assert.equal((await ciOn(gh(later({})), A, { acceptSuperseded: true })).ok, true);
  for (const o of [{ head_repository: { id: 2, owner: { login: 'f' } } }, { head_repository: { id: 2 } }, { head_branch: 'other' }, { event: 'pull_request_target' }, { head_repository: null }, { head_branch: undefined }, { event: undefined }]) {
    assert.equal((await ciOn(gh(later(o)), A, { acceptSuperseded: true })).ok, false, JSON.stringify(o));
  }
  // both runs without a head repository: no source on either side, nothing is replaced
  const bare = async (args) => (/check-runs/.test(args[0]) ? JSON.stringify([{ check_runs: runs }]) : JSON.stringify([{ workflow_runs: [{ ...mine, head_repository: null }, later({ head_repository: null })] }]));
  assert.equal((await ciOn(bare, A, { acceptSuperseded: true })).ok, false);
});

test('sec1563 r3: a second PR from the same head branch (another base) makes the source unusable; nothing is replaced', async () => {
  const runs = [run('traceability', 'failure', '2026-12-11T09:01:00Z', 1), run('traceability', 'success', '2026-12-11T09:40:00Z', 3)];
  const head = { event: 'pull_request', head_branch: 'feature', head_repository: { id: 1, owner: { login: 'o' } }, head_sha: A, path: DESC };
  const wr = (o = {}) => [{ workflow_runs: [{ ...head, check_suite_id: 1, created_at: '2026-12-11T09:00:00Z' }, { ...head, check_suite_id: 3, created_at: '2026-12-11T09:30:00Z', ...o }] }];
  const pr = (number, ref = 'feature', id = 1) => ({ number, head: { ref, repo: { id } } });
  const urls = [];
  const gh = (pulls, runsOf = wr()) => async (args) => {
    urls.push(args[0]);
    if (/check-runs/.test(args[0])) return JSON.stringify([{ check_runs: runs }]);
    if (/actions\/runs\?head_sha=/.test(args[0])) return JSON.stringify(runsOf);
    if (/pulls\?state=all/.test(args[0])) { if (pulls instanceof Error) throw pulls; return JSON.stringify([pulls]); }
    throw new Error(`unexpected ${args[0]}`);
  };
  assert.equal((await ciOn(gh([pr(7)]), A, { acceptSuperseded: true })).ok, true);
  assert.ok(urls.some((u) => u.includes(`head=${encodeURIComponent('o:feature')}`)));
  for (const [label, pulls] of [['two PRs', [pr(7), pr(8)]], ['none', []], ['another head in the answer', [pr(7, 'other')]], ['another repository', [pr(7, 'feature', 2)]], ['read fails', new Error('HTTP 500')]]) {
    assert.equal((await ciOn(gh(pulls), A, { acceptSuperseded: true })).ok, false, label);
  }
  // no owner login on the later run: no source, nothing is replaced
  assert.equal((await ciOn(gh([pr(7)], wr({ head_repository: { id: 1 } })), A, { acceptSuperseded: true })).ok, false);
  // both runs without an event or without a head branch: no source on either side
  for (const o of [{ event: undefined }, { head_branch: null }]) {
    const both = [{ workflow_runs: wr(o)[0].workflow_runs.map((w) => ({ ...w, ...o })) }];
    assert.equal((await ciOn(gh([pr(7)], both), A, { acceptSuperseded: true })).ok, false, JSON.stringify(o));
  }
});
