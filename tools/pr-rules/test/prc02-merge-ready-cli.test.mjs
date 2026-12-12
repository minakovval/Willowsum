// Створено: 2026-12-12
// PRC-02 (lead decision 2026-12-12): the merge-ready CLI (`main`, plain and `--wait`) turns `acceptSuperseded` on: an old
// failure of a non-security job is replaced by a green run of a later event of the same workflow on the same head.
// Security jobs, a re-run of the old event and automerge stay as they were (sec1027, sec1563, sec1575).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { main } from '../lib/merge-ready.mjs';

const HEAD = 'a'.repeat(40);
const APP = { id: 15368 };
const WF = '.github/workflows/pr-description.yml';
const OWNER = { login: 'owner' };
const cr = (name, conclusion, started_at, suite) => ({ name, status: 'completed', conclusion, started_at, app: APP, check_suite: { id: suite } });
const wr = (suite, created_at) => ({ check_suite_id: suite, path: WF, created_at, head_sha: HEAD, event: 'pull_request', head_branch: 'feature', head_repository: { id: 1, owner: OWNER } });

function world(runs, workflowRuns) {
  return async (args) => {
    const p = args[0];
    if (/\/pulls\/\d+$/.test(p)) return JSON.stringify({ additions: 10, deletions: 2, head: { sha: HEAD }, base: { repo: { owner: OWNER } }, labels: [], body: '', mergeable_state: 'clean' });
    if (p.includes('/reviews')) return JSON.stringify([[{ id: 1, commit_id: HEAD, body: 'Verdict: Ready', submitted_at: '2026-12-12T10:00:00Z', state: 'COMMENTED', user: OWNER }]]);
    if (p.includes('/check-runs')) return JSON.stringify([{ check_runs: runs }]);
    if (p.includes('/actions/runs?head_sha=')) return JSON.stringify([{ workflow_runs: workflowRuns }]);
    if (/pulls\?state=all/.test(p)) return JSON.stringify([[{ number: 7, head: { ref: 'feature', repo: { id: 1 } } }]]);
    if (p.includes('/compare/')) return JSON.stringify({ files: [] });
    if (p.includes('/pulls/') && p.includes('/files')) return JSON.stringify([[{ filename: 'apps/web/a.ts', additions: 1, deletions: 0 }]]);
    if (p.includes('/comments')) return JSON.stringify([[]]);
    throw new Error(`unexpected ${p}`);
  };
}
const run = async (runs, workflowRuns, argv = ['7']) => {
  const lines = [];
  const code = await main(argv, { gh: world(runs, workflowRuns), sleep: async () => {}, out: (s) => lines.push(s), err: () => {} });
  return { code, lines };
};
const OLD_EVENT = wr(1, '2026-12-12T09:00:00Z');
const NEW_EVENT = wr(2, '2026-12-12T09:30:00Z');

test('PRC-02 CLI: an old traceability failure plus a later event success is READY (plain and --wait)', async () => {
  const runs = [cr('web', 'success', '2026-12-12T09:01:00Z', 5), cr('traceability', 'failure', '2026-12-12T09:02:00Z', 1), cr('traceability', 'success', '2026-12-12T09:31:00Z', 2)];
  for (const argv of [['7'], ['7', '--wait']]) {
    const r = await run(runs, [OLD_EVENT, NEW_EVENT, wr(5, '2026-12-12T09:00:30Z')], argv);
    assert.equal(r.code, 0, argv.join(' '));
    assert.equal(r.lines.at(-1), 'READY');
  }
});

test('PRC-02 CLI: a security job failure with a later success stays FAIL', async () => {
  for (const name of ['secrets', 'security']) {
    const runs = [cr(name, 'failure', '2026-12-12T09:02:00Z', 1), cr(name, 'success', '2026-12-12T09:31:00Z', 2)];
    const r = await run(runs, [OLD_EVENT, NEW_EVENT]);
    assert.equal(r.code, 1, name);
    assert.ok(r.lines.some((l) => /FAIL/.test(l) && /CI/.test(l)), name);
  }
});

test('PRC-02 CLI: a re-run of the old event (its created_at is the old one) does not clear a failure of the newer event', async () => {
  const runs = [cr('traceability', 'failure', '2026-12-12T09:32:00Z', 2), cr('traceability', 'success', '2026-12-12T10:00:00Z', 1)];
  const r = await run(runs, [OLD_EVENT, NEW_EVENT]);
  assert.equal(r.code, 1);
  assert.ok(r.lines.some((l) => /FAIL/.test(l) && /CI/.test(l)));
});

test('PRC-02 CLI: the old failure alone (no later green run) stays FAIL', async () => {
  const r = await run([cr('traceability', 'failure', '2026-12-12T09:02:00Z', 1)], [OLD_EVENT]);
  assert.equal(r.code, 1);
});

test('PRC-02 CLI: --sync-confirm passes acceptSuperseded to syncConfirm (old failure replaced by a later event success)', async () => {
  const OLD = 'b'.repeat(40);
  const runs = [cr('traceability', 'failure', '2026-12-12T09:02:00Z', 1), cr('traceability', 'success', '2026-12-12T09:31:00Z', 2)];
  const gh = world(runs, [OLD_EVENT, NEW_EVENT]);
  const reviewsGh = async (args) => (args[0].includes('/reviews')
    ? JSON.stringify([[{ id: 1, commit_id: OLD, body: 'Verdict: Ready', submitted_at: '2026-12-12T10:00:00Z', state: 'COMMENTED', user: OWNER }]])
    : gh(args));
  const lines = [];
  await main(['7', '--sync-confirm'], { gh: reviewsGh, git: (a) => (a[0] === 'rev-list' ? (a.includes('--merges') ? 'm' : '') : a[0] === 'merge-tree' || a[0] === 'rev-parse' ? 'T' : ''), syncOptions: { fetch: false }, sleep: async () => {}, out: (s) => lines.push(s), err: () => {} });
  const sync = lines.find((l) => l.startsWith('sync-confirm:'));
  assert.ok(sync, lines.join('\n'));
  assert.doesNotMatch(sync, /CI: not green/);
});
