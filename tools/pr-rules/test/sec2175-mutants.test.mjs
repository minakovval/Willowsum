import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HEAVY_DEFERRED_JOB, heavyStillDeferred } from '../lib/ci-paths.mjs';
import { REQUIRED_JOBS, checkGreen } from '../../release-build/lib.mjs';

const run = (id, name, conclusion = 'success', slug = 'github-actions') => ({ id, name, conclusion, app: { slug } });

test('sec2175: only the latest deferral counts, and a later skipped mark does not defer again', () => {
  assert.equal(heavyStillDeferred([run(1, HEAVY_DEFERRED_JOB), run(2, 'e2e'), run(3, HEAVY_DEFERRED_JOB, 'skipped')]), false);
  assert.equal(heavyStillDeferred([run(1, HEAVY_DEFERRED_JOB), run(2, 'e2e'), run(3, HEAVY_DEFERRED_JOB)]), true);
});

test('sec2175: a check run of another app is no evidence for the release build', () => {
  const green = REQUIRED_JOBS.map((n, i) => run(10 + i, n, n === 'e2e' ? 'skipped' : 'success'));
  assert.equal(checkGreen([...green, run(1, HEAVY_DEFERRED_JOB), run(30, 'e2e', 'success', 'other-app')]).ok, false);
});
