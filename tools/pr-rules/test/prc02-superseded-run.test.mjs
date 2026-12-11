// Створено: 2026-12-11
// PRC-02: an older failed run (failure / timed_out / cancelled) of a check is replaced by a later-started green run of
// the same name and app on the same head. Security jobs (sec1027) stay red; the CLI takes it with `--accept-superseded`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ciVerdict } from '../lib/merge-ready.mjs';

const A = 'a'.repeat(40);
const APP = { id: 15368 };
const OLD = '2026-12-11T09:00:00Z';
const NEW = '2026-12-11T10:00:00Z';
const run = (name, conclusion, started_at, status = 'completed', app = APP) => ({ name, status, conclusion, started_at, app });
const opts = [{ acceptCancelled: true }, { acceptSuperseded: true }];

test('PRC-02: an older failure or timed_out run plus a newer success is ok', () => {
  for (const o of opts) for (const c of ['failure', 'timed_out', 'cancelled']) {
    const v = ciVerdict([run('PR description', c, OLD), run('PR description', 'success', NEW)], A, o);
    assert.equal(v.ok, true, c);
    assert.match(v.text, /PR description/);
  }
});

test('PRC-02: without an opt-in the old failure stays red', () => {
  assert.equal(ciVerdict([run('PR description', 'failure', OLD), run('PR description', 'success', NEW)], A).ok, false);
  assert.equal(ciVerdict([run('PR description', 'cancelled', OLD), run('PR description', 'success', NEW)], A).ok, false);
});

test('PRC-02: an older success plus a newer failure is red', () => {
  for (const o of opts) assert.equal(ciVerdict([run('PR description', 'success', OLD), run('PR description', 'failure', NEW)], A, o).ok, false);
});

test('PRC-02: a newer run still in progress is red', () => {
  for (const o of opts) assert.equal(ciVerdict([run('PR description', 'failure', OLD), run('PR description', null, NEW, 'in_progress')], A, o).ok, false);
});

test('PRC-02: a missing or invalid started_at is red', () => {
  for (const o of opts) for (const bad of [null, undefined, 'x']) {
    assert.equal(ciVerdict([run('PR description', 'failure', bad), run('PR description', 'success', NEW)], A, o).ok, false);
    assert.equal(ciVerdict([run('PR description', 'failure', OLD), run('PR description', 'success', bad)], A, o).ok, false);
  }
});

test('PRC-02: another head never counts (a success on another head is not in the list for this head)', () => {
  // check runs are read per head SHA: the success exists only on the other head, so this head has one failed run
  for (const o of opts) assert.equal(ciVerdict([run('PR description', 'failure', OLD)], A, o).ok, false);
});

test('PRC-02: another name or another app does not replace the failure', () => {
  for (const o of opts) {
    assert.equal(ciVerdict([run('PR description', 'failure', OLD), run('traceability', 'success', NEW)], A, o).ok, false);
    assert.equal(ciVerdict([run('PR description', 'failure', OLD), run('PR description', 'success', NEW, 'completed', { id: 1 })], A, o).ok, false);
  }
});

test('PRC-02: the same start time does not replace', () => {
  for (const o of opts) assert.equal(ciVerdict([run('PR description', 'failure', OLD), run('PR description', 'success', OLD)], A, o).ok, false);
});

test('PRC-02: a failure of a security job stays red even with a newer success (sec1027)', () => {
  for (const o of opts) for (const name of ['secrets', 'security']) for (const c of ['failure', 'timed_out']) {
    assert.equal(ciVerdict([run(name, c, OLD), run(name, 'success', NEW)], A, o).ok, false, `${name} ${c}`);
  }
});

test('PRC-02: action_required, neutral and stale are not replaced', () => {
  for (const o of opts) for (const c of ['action_required', 'neutral', 'stale']) {
    assert.equal(ciVerdict([run('PR description', c, OLD), run('PR description', 'success', NEW)], A, o).ok, false, c);
  }
});

test('PRC-02: a newer failure after a replaced one keeps the check red', () => {
  for (const o of opts) assert.equal(ciVerdict([run('PR description', 'failure', OLD), run('PR description', 'success', NEW), run('PR description', 'failure', '2026-12-11T11:00:00Z')], A, o).ok, false);
});
