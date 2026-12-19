// CICD-05@cloud FR1 (security review of #2039): the green-CI proof accepts only success/skipped and only the PR that
// actually merged the commit being built. Synthetic hashes; nothing is called.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { REQUIRED_JOBS, checkGreen, mergedPrOf } from '../lib.mjs';

const SHA = 'abcdef0123456789abcdef0123456789abcdef01';
const HEAD = '0123456789abcdef0123456789abcdef01234567';
const green = REQUIRED_JOBS.map((name) => ({ name, conclusion: 'success' }));

test('CICD-05@cloud FR1: neutral, stale, timed_out and action_required conclusions do not count as green', () => {
  for (const c of ['neutral', 'stale', 'timed_out', 'action_required', 'cancelled'])
    assert.equal(checkGreen(green.map((r) => (r.name === 'security' ? { ...r, conclusion: c } : r))).ok, false, c);
});

test('CICD-05@cloud FR1: the CI proof comes only from the PR that merged this very commit', () => {
  const merged = { number: 7, merged_at: '2026-12-19T10:00:00Z', merge_commit_sha: SHA, head: { sha: HEAD } };
  assert.equal(mergedPrOf([merged], SHA), merged);
  const open = { number: 8, merged_at: null, merge_commit_sha: SHA, head: { sha: HEAD } };
  const other = { number: 9, merged_at: '2026-12-18T10:00:00Z', merge_commit_sha: HEAD, head: { sha: HEAD } };
  assert.equal(mergedPrOf([open, other], SHA), null, 'an open PR or a PR merged as another commit proves nothing');
  assert.equal(mergedPrOf([open, other, merged], SHA), merged, 'not simply the first PR of the list');
  assert.equal(mergedPrOf([{ ...merged, head: { sha: 'HEAD' } }], SHA), null, 'a malformed head hash is refused');
  assert.equal(mergedPrOf(undefined, SHA), null);
});
