// Створено: 2026-12-11
// sec1575 (security review of #1575, PRC-02 part 1): the superseded-run rule is off by default. Only `acceptSuperseded`
// turns it on; automerge's `acceptCancelled` (sec1027: a cancelled run with a newer green twin) must not replace a real
// `failure` / `timed_out`, and automerge (unchanged in part 1) must not merge over one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { main as automerge } from '../lib/automerge.mjs';
import { ciOn, ciVerdict } from '../lib/merge-ready.mjs';

const A = 'a'.repeat(40);
const APP = { id: 15368 };
const DESC = '.github/workflows/pr-description.yml';
const SRC = 'pull_request|1|feature';
const OWNER = { login: 'owner' };
const run = (name, conclusion, started_at, suite) => ({ name, status: 'completed', conclusion, started_at, app: APP, check_suite: { id: suite } });
const workflows = new Map([[1, { path: DESC, source: SRC, created: Date.parse('2026-12-11T09:00:00Z') }], [3, { path: DESC, source: SRC, created: Date.parse('2026-12-11T09:30:00Z') }]]);
const failed = (c) => [run('traceability', c, '2026-12-11T09:01:00Z', 1), run('traceability', 'success', '2026-12-11T09:40:00Z', 3)];
const head = { event: 'pull_request', head_branch: 'feature', head_repository: { id: 1, owner: { login: 'o' } }, head_sha: A, path: DESC };
const wr = [{ workflow_runs: [{ ...head, check_suite_id: 1, created_at: '2026-12-11T09:00:00Z' }, { ...head, check_suite_id: 3, created_at: '2026-12-11T09:30:00Z' }] }];
const ONE_PR = [{ number: 7, head: { ref: 'feature', repo: { id: 1 } } }];

test('sec1575: acceptCancelled alone (automerge) never replaces a failure or timed_out, even with the workflow map', () => {
  for (const c of ['failure', 'timed_out']) {
    assert.equal(ciVerdict(failed(c), A, { acceptCancelled: true, workflows }).ok, false, c);
    assert.equal(ciVerdict(failed(c), A, { acceptSuperseded: true, workflows }).ok, true, c);
  }
  // sec1027 unchanged: a cancelled run with a newer green twin still passes with acceptCancelled
  assert.equal(ciVerdict(failed('cancelled'), A, { acceptCancelled: true }).ok, true);
});

test('sec1575: ciOn with acceptCancelled alone reads no workflow runs and keeps a failure red', async () => {
  const urls = [];
  const gh = async (args) => {
    urls.push(args[0]);
    if (/check-runs/.test(args[0])) return JSON.stringify([{ check_runs: failed('failure') }]);
    if (/actions\/runs\?head_sha=/.test(args[0])) return JSON.stringify(wr);
    if (/pulls\?state=all/.test(args[0])) return JSON.stringify([ONE_PR]);
    throw new Error(`unexpected ${args[0]}`);
  };
  assert.equal((await ciOn(gh, A, { acceptCancelled: true })).ok, false);
  assert.ok(!urls.some((u) => /actions\/runs/.test(u)));
  assert.equal((await ciOn(gh, A, { acceptSuperseded: true })).ok, true);
});

test('sec1575: automerge (unchanged in part 1) does not merge over a failure replaced only by a later green run', async () => {
  const writes = [];
  const gh = async (args) => {
    if (args[0] === '-X') { writes.push(args); return args[2].endsWith('/merge') ? JSON.stringify({ merged: true, sha: 'f'.repeat(40) }) : '{}'; }
    const p = args[0];
    if (/\/pulls\/\d+$/.test(p)) return JSON.stringify({ state: 'open', draft: false, head: { sha: A }, base: { repo: { owner: OWNER } }, labels: [], body: 'body', mergeable_state: 'clean', additions: 10, deletions: 0 });
    if (p.includes('/reviews')) return JSON.stringify([[{ id: 1, commit_id: A, body: 'Verdict: Ready', submitted_at: '2026-12-11T10:00:00Z', state: 'COMMENTED', user: OWNER }]]);
    if (p.includes('/check-runs')) return JSON.stringify([{ check_runs: failed('failure') }]);
    if (/actions\/runs\?head_sha=/.test(p)) return JSON.stringify(wr);
    if (/pulls\?state=all/.test(p)) return JSON.stringify([ONE_PR]);
    if (p.includes('/compare/')) return JSON.stringify({ files: [] });
    if (p.includes('/pulls/') && p.includes('/files')) return JSON.stringify([[{ filename: 'apps/web/a.ts', additions: 10, deletions: 0 }]]);
    if (p.includes('/comments')) return JSON.stringify([[]]);
    if (p.includes('/pulls?state=open')) return JSON.stringify([[]]);
    throw new Error(`unexpected ${p}`);
  };
  const out = [];
  const code = await automerge(['7'], { gh, git: () => () => '', root: '/nonexistent', sleep: async () => {}, out: (s) => out.push(s), err: () => {}, intervalMs: 0, tries: 1 });
  assert.equal(code, 1, out.join('\n'));
  assert.ok(!writes.some((w) => w[2].endsWith('/merge')), 'no merge call');
  assert.ok(out.some((l) => /traceability=failure/.test(l)), out.join('\n'));
});

test('sec1575: only a later success replaces; a later skipped run never clears a failure', () => {
  for (const c of ['skipped', 'neutral', 'cancelled', 'timed_out', 'failure']) {
    const runs = [run('traceability', 'failure', '2026-12-11T09:01:00Z', 1), run('traceability', c, '2026-12-11T09:40:00Z', 3)];
    assert.equal(ciVerdict(runs, A, { acceptSuperseded: true, workflows }).ok, false, c);
  }
});

test('sec1575: a workflow run of another head never enters the map, even with the same source and a suite id seen on this head', async () => {
  const other = [{ workflow_runs: [{ ...head, check_suite_id: 1, created_at: '2026-12-11T09:00:00Z' }, { ...head, head_sha: 'b'.repeat(40), check_suite_id: 3, created_at: '2026-12-11T09:30:00Z' }] }];
  const gh = (wrs) => async (args) => {
    if (/check-runs/.test(args[0])) return JSON.stringify([{ check_runs: failed('failure') }]);
    if (/actions\/runs\?head_sha=/.test(args[0])) return JSON.stringify(wrs);
    if (/pulls\?state=all/.test(args[0])) return JSON.stringify([ONE_PR]);
    throw new Error(`unexpected ${args[0]}`);
  };
  assert.equal((await ciOn(gh(wr), A, { acceptSuperseded: true })).ok, true);
  assert.equal((await ciOn(gh(other), A, { acceptSuperseded: true })).ok, false);
});
