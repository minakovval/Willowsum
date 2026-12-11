// Створено: 2026-12-11
// PRC-02: `merge-ready.mjs --accept-superseded` passes the CI line for an older failed run replaced by a newer green one;
// without the flag the CLI stays red.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { main } from '../lib/merge-ready.mjs';

const A = 'a'.repeat(40);
const APP = { id: 15368 };
const cr = (name, conclusion, started_at, suite) => ({ name, status: 'completed', conclusion, started_at, app: APP, check_suite: { id: suite } });
const wr = (suite, created_at) => ({ check_suite_id: suite, path: '.github/workflows/pr-description.yml', created_at, head_sha: A, event: 'pull_request', head_branch: 'feature', head_repository: { id: 1, owner: { login: 'o' } } });

async function ciLine(argv) {
  const gh = async (args) => {
    const u = args[0];
    if (/check-runs/.test(u)) return JSON.stringify([{ check_runs: [cr('traceability', 'failure', '2026-12-11T09:00:00Z', 1), cr('traceability', 'success', '2026-12-11T10:00:00Z', 2)] }]);
    if (/actions\/runs\?head_sha=/.test(u)) return JSON.stringify([{ workflow_runs: [wr(1, '2026-12-11T08:59:00Z'), wr(2, '2026-12-11T09:59:00Z')] }]);
    if (/pulls\?state=all/.test(u)) return JSON.stringify([[{ number: 7, head: { ref: 'feature', repo: { id: 1 } } }]]);
    if (/pulls\/7$/.test(u)) return JSON.stringify({ number: 7, head: { sha: A }, base: { ref: 'main' }, labels: [], body: '', user: { login: 'x' }, mergeable_state: 'clean', draft: false });
    return '[]';
  };
  const lines = [];
  await main(argv, { gh, out: (s) => lines.push(s), err: () => {} });
  return lines.find((l) => /CI:/.test(l));
}

test('PRC-02: the CLI keeps an old failure red without the flag and accepts it with --accept-superseded', async () => {
  assert.match(await ciLine(['7']), /FAIL.*not green.*traceability=failure/);
  assert.match(await ciLine(['--accept-superseded', '7']), /^ok.*CI: 2 check runs success/);
});
