// Security review of PR #1344: survivors of the mutation run (SHA length bounds, the superseding run must finish
// before the merge) and the `\s` in the SHA group that crosses a line break.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluate, verdictOf } from '../lib/daily.mjs';

test('SEC 1344: the SHA in the verdict is 7..40 hex characters', () => {
  assert.equal(verdictOf('Verdict: Ready (a1b2c3)', 'review'), null);
  assert.equal(verdictOf(`Verdict: Ready (${'a'.repeat(41)})`, 'review'), null);
  assert.equal(verdictOf(`Verdict: Ready (${'a'.repeat(40)})`, 'review'), 'Ready');
  assert.equal(verdictOf('Verdict: Ready (a1b2c3d)', 'review'), 'Ready');
  assert.equal(verdictOf('Verdict: Ready(a1b2c3d)', 'review'), null);
});

// Defect (non-blocking): `\s*` in the SHA group matches a newline, so the parenthesis may span lines.
test('SEC 1344: the SHA parenthesis stays on the verdict line', () => {
  assert.equal(verdictOf('Verdict: Ready (a1b2c3d\n)', 'review'), null);
  assert.equal(verdictOf('Verdict: Ready (\na1b2c3d)', 'review'), null);
});

const JOBS = ['web'];
const HEAD = 'a'.repeat(40);
const MERGE = 'c'.repeat(40);
const mk = (id, conclusion, started, completed) => ({ id, name: 'web', app: 'github-actions', status: 'completed', conclusion, started_at: started, completed_at: completed });
const findings = (checkRuns) =>
  evaluate({
    now: '2026-12-10T12:00:00Z',
    window: { since: '2026-12-09T11:00:00Z', until: '2026-12-10T12:00:00Z' },
    owner: 'repo-owner',
    main: { name: 'main', head: MERGE },
    activities: [{ timestamp: '2026-12-10T10:00:00Z', activity_type: 'pr_merge', before: 'b'.repeat(40), after: MERGE, actor: 'repo-owner' }],
    commits: [{ sha: MERGE, date: '2026-12-10T10:00:00Z', title: 'PRC-02: x (#9)', pulls: [{ number: 9, merged_at: '2026-12-10T10:00:00Z', merge_commit_sha: MERGE, base_ref: 'main' }] }],
    pulls: [
      {
        number: 9, title: 'PRC-02: x', merged_at: '2026-12-10T10:00:00Z', base_ref: 'main', head_sha: HEAD, head_date: '2026-12-10T09:40:00Z', merge_commit_sha: MERGE, labels: [],
        files: [{ filename: 'docs/ops/integrations.md', status: 'modified' }],
        reviews: [{ id: 1, body: 'Verdict: Ready', commit_id: HEAD, submitted_at: '2026-12-10T09:55:00Z', user: 'repo-owner', state: 'COMMENTED' }],
        comments: [], checkRuns, requiredJobs: JOBS,
      },
    ],
    branches: [],
  }).findings.filter((f) => f.rule === 'FR 3').map((f) => f.message).join('\n');

test('SEC 1344: a success that finished after the merge does not excuse a cancelled run', () => {
  const cancelled = mk(20, 'cancelled', '2026-12-10T09:46:00Z', '2026-12-10T09:50:00Z');
  const lateSuccess = mk(10, 'success', '2026-12-10T09:47:00Z', '2026-12-10T10:30:00Z');
  assert.match(findings([cancelled, lateSuccess]), /web: cancelled/);
  const okSuccess = mk(10, 'success', '2026-12-10T09:47:00Z', '2026-12-10T09:52:00Z');
  assert.equal(findings([cancelled, okSuccess]), '');
});

