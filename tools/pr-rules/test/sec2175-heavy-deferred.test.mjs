// Security review of #2175: a head whose heavy tests were put off never looks tested because of another PR's check runs
// on the same commit, a tolerated cancelled check, or the release build's own green check.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HEAVY_DEFERRED_JOB } from '../lib/ci-paths.mjs';
import { ciVerdict } from '../lib/merge-ready.mjs';
import { REQUIRED_JOBS, checkGreen } from '../../release-build/lib.mjs';

const SHA = 'a'.repeat(40);
const run = (id, name, conclusion = 'success') => ({ id, name, status: 'completed', conclusion, check_suite: { id: 1 + Math.floor(id / 10) }, app: { id: 15368, slug: 'github-actions' }, started_at: new Date(Date.UTC(2026, 11, 21, 10, 0, id)).toISOString() });
const MATRIX = 'api ${{ matrix.part }}';
const draft = [run(1, 'changes'), run(2, HEAVY_DEFERRED_JOB), run(3, MATRIX, 'skipped'), run(4, 'e2e', 'skipped'), run(5, 'web'), run(6, 'api')];
const light = [run(11, 'changes'), run(12, HEAVY_DEFERRED_JOB, 'skipped'), run(13, MATRIX, 'skipped'), run(14, 'e2e', 'skipped'), run(15, 'web', 'skipped'), run(16, 'api', 'skipped')];
const full = [run(21, 'changes'), run(22, HEAVY_DEFERRED_JOB, 'skipped'), run(23, 'api integration 1/5'), run(24, 'e2e'), run(25, 'web'), run(26, 'api')];

test('sec2175: a docs-only run of another PR on the same commit does not stand in for the heavy tests', () => {
  for (const o of [{}, { acceptCancelled: true, acceptSuperseded: true }]) {
    assert.equal(ciVerdict([...draft, ...light], SHA, o).ok, false);
    assert.equal(ciVerdict([...draft, ...light, ...full], SHA, o).ok, true);
  }
});

test('sec2175: the red line of a deferred head says so, so ml.sh does not take it for a lone cancelled traceability', () => {
  const text = ciVerdict([...draft, run(7, 'traceability', 'cancelled')], SHA).text;
  assert.doesNotMatch(`FAIL ${text}`, /^FAIL CI: not green on [0-9a-f]+: (traceability=cancelled(, )?)+$/);
});

test('sec2175: the release build refuses a head whose heavy tests have not run', () => {
  const rest = REQUIRED_JOBS.filter((n) => !['changes', 'web', 'api', 'e2e'].includes(n)).map((n, i) => run(30 + i, n));
  assert.equal(checkGreen([...draft, ...rest]).ok, false);
  assert.deepEqual(checkGreen([...draft, ...full, ...rest]), { ok: true, problems: [] });
});
