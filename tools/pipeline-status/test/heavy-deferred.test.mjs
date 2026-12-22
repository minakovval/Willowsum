// Створено: 2026-12-21 · Оновлено: 2026-12-21
// Heavy tests once per PR (docs/decisions/log/2026-12-21-owner-heavy-tests-once.md): the status line of a draft says that
// its heavy tests have not run, instead of a plain «green».
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ciSummary } from '../lib.mjs';

const run = (name, conclusion, id) => ({ id, name, check_suite: { id }, status: 'completed', conclusion, started_at: `2026-12-21T10:0${id}:00Z` });

test('a head whose heavy tests are put off is not a plain green', () => {
  assert.equal(ciSummary([run('api', 'success', 1), run('heavy-tests-deferred', 'success', 2)]).text, 'green 1, heavy tests deferred');
});

test('after the full run the marker is skipped and the line is a plain green', () => {
  const runs = [run('heavy-tests-deferred', 'success', 1), run('heavy-tests-deferred', 'skipped', 2), run('api', 'success', 3)];
  assert.equal(ciSummary(runs).text, 'green 2');
});

test('a red check of a deferred head stays red', () => {
  assert.equal(ciSummary([run('web', 'failure', 1), run('heavy-tests-deferred', 'success', 2)]).state, 'red');
});
