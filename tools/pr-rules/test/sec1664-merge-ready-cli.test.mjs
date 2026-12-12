// Створено: 2026-12-12
// sec1664: the merge-ready CLI turns on `acceptSuperseded` only, never `acceptCancelled` (sec1575): a cancelled
// security job with a later-started success from another workflow file (no later event of the same workflow and
// source) stays red in `main`, plain and `--wait`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { main } from '../lib/merge-ready.mjs';

const HEAD = 'b'.repeat(40);
const APP = { id: 15368 };
const OWNER = { login: 'owner' };
const cr = (name, conclusion, started_at, suite) => ({ name, status: 'completed', conclusion, started_at, app: APP, check_suite: { id: suite } });
const wr = (suite, path, created_at) => ({ check_suite_id: suite, path, created_at, head_sha: HEAD, event: 'pull_request', head_branch: 'feature', head_repository: { id: 1, owner: OWNER } });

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

test('sec1664: the CLI never accepts a cancelled security job by start time alone (acceptCancelled stays off)', async () => {
  for (const name of ['secrets', 'security']) {
    const runs = [cr(name, 'cancelled', '2026-12-12T09:02:00Z', 1), cr(name, 'success', '2026-12-12T09:31:00Z', 2)];
    const wfs = [wr(1, '.github/workflows/pr-checks.yml', '2026-12-12T09:00:00Z'), wr(2, '.github/workflows/other.yml', '2026-12-12T09:30:00Z')];
    for (const argv of [['7'], ['7', '--wait']]) {
      const lines = [];
      const code = await main(argv, { gh: world(runs, wfs), sleep: async () => {}, out: (s) => lines.push(s), err: () => {} });
      assert.equal(code, 1, `${name} ${argv.join(' ')}`);
      assert.ok(lines.some((l) => /FAIL/.test(l) && new RegExp(`${name}=cancelled`).test(l)), `${name} ${argv.join(' ')}`);
    }
  }
});
