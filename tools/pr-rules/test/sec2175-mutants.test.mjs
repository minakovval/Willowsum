import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HEAVY_DEFERRED_JOB, heavyStillDeferred } from '../lib/ci-paths.mjs';
import { REQUIRED_JOBS, checkGreen } from '../../release-build/lib.mjs';

const run = (id, name, conclusion = 'success', slug = 'github-actions') => ({ id, name, conclusion, check_suite: { id: 1 + Math.floor(id / 10) }, app: { slug } });

test('sec2175: only the latest deferral counts, and a later skipped mark does not defer again', () => {
  const full = [run(11, HEAVY_DEFERRED_JOB, 'skipped'), run(12, 'e2e'), run(13, 'api')];
  assert.equal(heavyStillDeferred([run(1, HEAVY_DEFERRED_JOB), ...full, run(21, HEAVY_DEFERRED_JOB, 'skipped')]), false);
  assert.equal(heavyStillDeferred([run(1, HEAVY_DEFERRED_JOB), ...full, run(21, HEAVY_DEFERRED_JOB)]), true);
});

test('sec2175: a check run of another app is no evidence for the release build', () => {
  const green = REQUIRED_JOBS.map((n, i) => run(10 + i, n, n === 'e2e' ? 'skipped' : 'success'));
  assert.equal(checkGreen([...green, run(1, HEAVY_DEFERRED_JOB), run(30, 'e2e', 'success', 'other-app')]).ok, false);
});
