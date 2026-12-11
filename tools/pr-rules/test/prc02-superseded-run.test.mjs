// Створено: 2026-12-11
// PRC-02: an older failed run (failure / timed_out / cancelled) of a check is replaced by a green run of the same name
// and app from the same workflow file and a later event on the same head (sec1563: ordered by the event, not by the
// attempt's start). Security jobs (sec1027) stay red; the CLI takes it with `--accept-superseded`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ciVerdict } from '../lib/merge-ready.mjs';

const A = 'a'.repeat(40);
const APP = { id: 15368 };
const OLD = '2026-12-11T09:00:00Z';
const NEW = '2026-12-11T10:00:00Z';
const WF = '.github/workflows/pr-description.yml';
// suite 1: the older event, suite 2: the newer event, suite 3: a third, newest event — all of one workflow file
const SRC = 'pull_request|1|feature';
const workflows = new Map([[1, { path: WF, source: SRC, created: Date.parse(OLD) }], [2, { path: WF, source: SRC, created: Date.parse(NEW) }], [3, { path: WF, source: SRC, created: Date.parse('2026-12-11T11:00:00Z') }]]);
const run = (name, conclusion, started_at, suite, status = 'completed', app = APP) => ({ name, status, conclusion, started_at, app, check_suite: { id: suite } });
const opts = [{ acceptCancelled: true, workflows }, { acceptSuperseded: true, workflows }];

test('PRC-02: an older failure or timed_out run plus a newer success is ok', () => {
  for (const o of opts) for (const c of ['failure', 'timed_out', 'cancelled']) {
    const v = ciVerdict([run('traceability', c, OLD, 1), run('traceability', 'success', NEW, 2)], A, o);
    assert.equal(v.ok, true, c);
    assert.match(v.text, new RegExp(`${c} traceability`));
  }
});

test('PRC-02: without an opt-in the old failure stays red', () => {
  assert.equal(ciVerdict([run('traceability', 'failure', OLD, 1), run('traceability', 'success', NEW, 2)], A, { workflows }).ok, false);
  assert.equal(ciVerdict([run('traceability', 'cancelled', OLD, 1), run('traceability', 'success', NEW, 2)], A, { workflows }).ok, false);
});

test('PRC-02: an older success plus a newer failure is red', () => {
  for (const o of opts) assert.equal(ciVerdict([run('traceability', 'success', OLD, 1), run('traceability', 'failure', NEW, 2)], A, o).ok, false);
});

test('PRC-02: a newer run still in progress is red', () => {
  for (const o of opts) assert.equal(ciVerdict([run('traceability', 'failure', OLD, 1), run('traceability', null, NEW, 2, 'in_progress')], A, o).ok, false);
});

test('PRC-02: a suite without a known workflow run is red', () => {
  for (const o of opts) {
    assert.equal(ciVerdict([run('traceability', 'failure', OLD, 9), run('traceability', 'success', NEW, 2)], A, o).ok, false);
    assert.equal(ciVerdict([run('traceability', 'failure', OLD, 1), run('traceability', 'success', NEW, 9)], A, o).ok, false);
  }
});

test('PRC-02: another head never counts (a success on another head is not in the list for this head)', () => {
  for (const o of opts) assert.equal(ciVerdict([run('traceability', 'failure', OLD, 1)], A, o).ok, false);
});

test('PRC-02: another name or another app does not replace the failure', () => {
  for (const o of opts) {
    assert.equal(ciVerdict([run('traceability', 'failure', OLD, 1), run('web', 'success', NEW, 2)], A, o).ok, false);
    assert.equal(ciVerdict([run('traceability', 'failure', OLD, 1), run('traceability', 'success', NEW, 2, 'completed', { id: 1 })], A, o).ok, false);
  }
});

test('PRC-02: the same event (one check suite) does not replace', () => {
  for (const o of opts) assert.equal(ciVerdict([run('traceability', 'failure', OLD, 1), run('traceability', 'success', NEW, 1)], A, o).ok, false);
});

test('PRC-02: a failure of a security job stays red even with a newer success (sec1027)', () => {
  for (const o of opts) for (const name of ['secrets', 'security']) for (const c of ['failure', 'timed_out']) {
    assert.equal(ciVerdict([run(name, c, OLD, 1), run(name, 'success', NEW, 2)], A, o).ok, false, `${name} ${c}`);
  }
});

test('PRC-02: action_required, neutral and stale are not replaced', () => {
  for (const o of opts) for (const c of ['action_required', 'neutral', 'stale']) {
    assert.equal(ciVerdict([run('traceability', c, OLD, 1), run('traceability', 'success', NEW, 2)], A, o).ok, false, c);
  }
});

test('PRC-02: a newer failure after a replaced one keeps the check red', () => {
  for (const o of opts) assert.equal(ciVerdict([run('traceability', 'failure', OLD, 1), run('traceability', 'success', NEW, 2), run('traceability', 'failure', '2026-12-11T11:00:00Z', 3)], A, o).ok, false);
});
