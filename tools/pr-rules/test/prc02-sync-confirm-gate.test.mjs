// Створено: 2026-12-22
// PRC-02: after a sync of a non-draft PR `merge-gate` is red only because no verdict names the new head. `--sync-confirm`
// must not wait for it (a deadlock, seen on #2207), and nothing else may get weaker: every other check still stops the
// confirmation, and the merge itself still needs `merge-gate`, the size, the owner's line and the rounds.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluate, main, syncConfirm } from '../lib/merge-ready.mjs';

const OLD = 'b'.repeat(40);
const HEAD = 'a'.repeat(40);
const APP = { id: 15368 };
const OWNER = { login: 'owner' };
const GATE = '.github/workflows/merge-gate.yml';
const CHECKS = '.github/workflows/pr-checks.yml';
const at = (min) => `2026-12-22T01:${String(min).padStart(2, '0')}:00Z`;
const check = (name, conclusion, suite, min = 5) => ({ id: suite * 100, name, status: conclusion ? 'completed' : 'in_progress', conclusion, started_at: at(min), app: APP, check_suite: { id: suite } });
const flow = (suite, path, event = 'pull_request', min = 5) => ({ check_suite_id: suite, path, created_at: at(min), head_sha: HEAD, event, head_branch: 'feature', head_repository: { id: 1, owner: OWNER } });
const WEB = check('web', 'success', 1);
const REQS = check('requirements', 'success', 1);
const GATE_RED = check('merge-gate', 'failure', 2);
const FLOWS = [flow(1, CHECKS), flow(2, GATE)];
const READY_ON = (id, commit) => ({ id, commit_id: commit, body: 'Verdict: Ready', submitted_at: at(id), state: 'COMMENTED', user: OWNER });

/** A PR synced after a Ready verdict on OLD; a posted review joins the list, as on GitHub. */
function world({ runs = [REQS, WEB, GATE_RED], flows = FLOWS, pr = {}, files = [{ filename: 'apps/web/a.ts', additions: 1, deletions: 0 }], reviews = [READY_ON(1, OLD)], onPost } = {}) {
  const w = { runs, flows, reviews: [...reviews], posted: [] };
  w.gh = async (args) => {
    if (args[0] === '-X') {
      const body = args.at(-1).slice('body='.length);
      w.posted.push(body);
      w.reviews.push({ id: 50, commit_id: HEAD, body, submitted_at: at(50), state: 'COMMENTED', user: OWNER });
      onPost?.(w);
      return '{}';
    }
    const p = args[0];
    if (/\/pulls\/\d+$/.test(p)) return JSON.stringify({ state: 'open', draft: false, additions: 1, deletions: 0, head: { sha: HEAD }, base: { repo: { owner: OWNER } }, labels: [], body: '', mergeable_state: 'clean', ...pr });
    if (p.includes('/reviews')) return JSON.stringify([w.reviews]);
    if (p.includes('/check-runs')) return JSON.stringify([{ check_runs: w.runs }]);
    if (p.includes('/actions/runs?head_sha=')) {
      if (w.flows instanceof Error) throw w.flows;
      return JSON.stringify([{ workflow_runs: w.flows }]);
    }
    if (/pulls\?state=all/.test(p)) return JSON.stringify([[{ number: 7, head: { ref: 'feature', repo: { id: 1 } } }]]);
    if (p.includes('/compare/')) return JSON.stringify({ files: [] });
    if (p.includes('/pulls/') && p.includes('/files')) return JSON.stringify([files]);
    if (p.includes('/comments')) return JSON.stringify([[]]);
    throw new Error(`unexpected ${p}`);
  };
  return w;
}
/** Git answers of one mechanical merge of `main` that leaves the PR's diff as it was. */
const git = (a) => (a[0] === 'rev-list' ? (a.includes('--merges') ? 'm' : '') : a[0] === 'merge-tree' || a[0] === 'rev-parse' ? 'T' : a[0] === 'diff' ? 'a.ts' : '');
const ci = { acceptSuperseded: true };
const confirm = (w, options = ci) => syncConfirm(7, { gh: w.gh, git, fetch: false, ci: options });
const quiet = { sleep: async () => {}, err: () => {} };

test('sync-confirm: a red, pending or cancelled merge-gate does not stop the verdict, and the review says it was left out', async () => {
  for (const gate of [GATE_RED, check('merge-gate', null, 2), check('merge-gate', 'cancelled', 2)]) {
    for (const options of [ci, { acceptCancelled: true }]) {
      const w = world({ runs: [REQS, WEB, gate] });
      const r = await confirm(w, options);
      assert.equal(r.posted, 1, r.lines.join('\n'));
      assert.match(w.posted[0], /2 check runs success\/skipped .*merge-gate not counted/);
    }
  }
});

test('sync-confirm: any other red or pending check, deferred heavy tests or no other check still post nothing', async () => {
  const cases = [
    [[REQS, WEB, GATE_RED, check('api', 'failure', 1)], /not green.*api=failure/],
    [[REQS, WEB, GATE_RED, check('secrets', 'failure', 1)], /not green.*secrets=failure/],
    [[REQS, WEB, GATE_RED, check('e2e', null, 1)], /not completed.*e2e/],
    [[REQS, WEB, GATE_RED, check('heavy-tests-deferred', 'success', 1)], /heavy tests deferred/],
    [[GATE_RED], /no check runs yet/],
  ];
  for (const [runs, text] of cases) {
    const w = world({ runs });
    const r = await confirm(w);
    assert.equal(r.posted, 0, String(text));
    assert.match(r.lines[0], text);
    assert.equal(w.posted.length, 0);
  }
});

test('sync-confirm: only merge-gate of merge-gate.yml is left out; a namesake of another workflow, an unknown run or unreadable runs still stop it', async () => {
  for (const flows of [[flow(1, CHECKS), flow(2, CHECKS)], [flow(1, CHECKS)], new Error('HTTP 502')]) {
    const w = world({ flows });
    const r = await confirm(w);
    assert.equal(r.posted, 0);
    assert.match(r.lines[0], /not green.*merge-gate=failure/);
  }
  // Another check of the merge-gate workflow is not the gate.
  const other = world({ runs: [REQS, WEB, check('other', 'failure', 2)] });
  assert.equal((await confirm(other)).posted, 0);
});

test('sync-confirm: right after a sync, before requirements and web are there, nothing is posted', async () => {
  const quick = check('sensitive-label', 'success', 1);
  for (const [runs, text] of [
    [[quick, GATE_RED], /no requirements, web check .*not finished/],
    [[quick, REQS, GATE_RED], /no web check/],
    [[quick, WEB, GATE_RED], /no requirements check/],
  ]) {
    const w = world({ runs });
    const r = await confirm(w);
    assert.equal(r.posted, 0, String(text));
    assert.match(r.lines[0], text);
  }
});

test('sync-confirm keeps the CI options of its caller: automerge replaces no old failure, the CLI no cancelled twin', async () => {
  const oldFailure = { runs: [REQS, WEB, check('web', 'failure', 4, 3), GATE_RED], flows: [...FLOWS, flow(4, CHECKS, 'pull_request', 3)] };
  assert.equal((await confirm(world(oldFailure), { acceptSuperseded: true })).posted, 1);
  assert.equal((await confirm(world(oldFailure), { acceptCancelled: true })).posted, 0);
  // A cancelled run with a later success, but no workflow run that orders them by event.
  const twin = { runs: [REQS, WEB, check('web', 'cancelled', 4, 3), GATE_RED] };
  assert.equal((await confirm(world(twin), { acceptCancelled: true })).posted, 1);
  assert.equal((await confirm(world(twin), { acceptSuperseded: true })).posted, 0);
});

test('the merge stays blocked while merge-gate is red, and opens once its review run is green', async () => {
  const w = world();
  const lines = [];
  assert.equal(await main(['7', '--sync-confirm'], { gh: w.gh, git, syncOptions: { fetch: false }, out: (s) => lines.push(s), ...quiet }), 1);
  assert.equal(w.posted.length, 1, lines.join('\n'));
  assert.ok(lines.some((l) => /^FAIL CI: not green.*merge-gate=failure/.test(l)), lines.join('\n'));
  assert.equal(lines.at(-1), 'NOT READY');

  w.runs = [...w.runs, check('merge-gate', 'success', 3, 51)];
  w.flows = [...w.flows, flow(3, GATE, 'pull_request_review', 51)];
  assert.equal((await evaluate(7, { gh: w.gh, ci, ...quiet })).ready, true);
});

test('after the confirmation the size, the owner line and the round limit still block the merge', async () => {
  const rounds = [1, 2, 3, 4].map((i) => ({ ...READY_ON(i, String(i).repeat(40)), body: 'Verdict: Changes requested' }));
  const cases = [
    [{ files: [{ filename: 'apps/web/a.ts', additions: 900, deletions: 0 }, { filename: 'docs/b.md', additions: 1, deletions: 0 }] }, /^FAIL size:/],
    [{ pr: { labels: [{ name: 'owner-decision' }] } }, /^FAIL .*owner/i],
    [{ reviews: [...rounds, READY_ON(9, OLD)] }, /^FAIL .*round/i],
  ];
  for (const [over, text] of cases) {
    // The other checks and merge-gate itself are green after the review: only the condition under test is left.
    const w = world({ ...over, onPost: (x) => { x.runs = [REQS, WEB, check('merge-gate', 'success', 3, 51)]; x.flows = [flow(1, CHECKS), flow(3, GATE, 'pull_request_review', 51)]; } });
    const lines = [];
    const code = await main(['7', '--sync-confirm'], { gh: w.gh, git, syncOptions: { fetch: false }, out: (s) => lines.push(s), ...quiet });
    assert.equal(w.posted.length, 1, lines.join('\n'));
    assert.equal(code, 1, lines.join('\n'));
    assert.ok(lines.some((l) => text.test(l)), lines.join('\n'));
    assert.equal(lines.filter((l) => l.startsWith('FAIL')).length, 1, lines.join('\n'));
  }
});
