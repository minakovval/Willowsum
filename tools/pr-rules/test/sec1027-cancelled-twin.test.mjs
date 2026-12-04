// Створено: 2026-12-04
// Security review of #1027 (PRC-02): mutants of `ciVerdict` that survived the PR's own tests. Only a `cancelled`
// run may be excused, and only by a newer twin whose conclusion is exactly `success`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ciVerdict } from '../lib/merge-ready.mjs';

const A = 'a'.repeat(40);
const APP = { id: 15368 };
const run = (name, conclusion, started_at) => ({ name, status: 'completed', conclusion, started_at, app: APP });
const OLD = '2026-12-03T09:00:00Z';
const NEW = '2026-12-03T10:00:00Z';

test('sec1027: a failed security job stays red even with a newer successful run of the same name', () => {
  for (const conclusion of ['failure', 'timed_out', 'action_required', 'neutral', 'stale']) {
    const v = ciVerdict([run('secrets', conclusion, OLD), run('secrets', 'success', NEW)], A, { acceptCancelled: true });
    assert.equal(v.ok, false, conclusion);
    assert.match(v.text, new RegExp(`secrets=${conclusion}`));
  }
});

test('sec1027: a cancelled security job is not excused by a newer skipped run of the same name', () => {
  const v = ciVerdict([run('web', 'success', NEW), run('security', 'cancelled', OLD), run('security', 'skipped', NEW)], A, { acceptCancelled: true });
  assert.equal(v.ok, false);
  assert.match(v.text, /security=cancelled/);
});
