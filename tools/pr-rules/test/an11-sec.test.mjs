// АН-11 security review (PR #1878): the log is append-only, an old event is never a new one, a truncated file
// list or an unreadable log never passes silently.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluate } from '../lib/daily.mjs';
import { LOG_FILE, parseLog, processChangeProblems } from '../lib/process-changes.mjs';

const event = (o = {}) => ({
  id: 'PC-1', date: '2026-12-17', change: 'новий крок', effect: 'менше кіл', metric: 'rounds на PR', checkOn: '2027-01-17', ...o,
});
const line = (o) => JSON.stringify(o);
const agents = { filename: 'AGENTS.md', status: 'modified', patch: '+x' };

test('АН-11 sec: an edited old event is not a new event (the log is append-only)', () => {
  const old = event({ id: 'old' });
  const edited = { filename: LOG_FILE, status: 'modified', patch: `@@ -1 +1 @@\n-${line(old)}\n+${line({ ...old, change: 'інше' })}` };
  const p = processChangeProblems([agents, edited]);
  assert.ok(p.some((m) => /append-only/.test(m)), p.join('\n'));
  assert.ok(p.some((m) => /adds no new event/.test(m)), p.join('\n'));
});

test('АН-11 sec: an old event moved or re-added with its id is not new', () => {
  const old = event({ id: 'old' });
  const readded = { filename: LOG_FILE, status: 'modified', patch: `@@ -1,2 +1,2 @@\n ${line(old)}\n+${line(old)}` };
  assert.ok(processChangeProblems([agents, readded]).some((m) => /adds no new event/.test(m)));
});

test('АН-11 sec: removing lines from the log, or the log itself, fails even without a process change', () => {
  const removedLine = { filename: LOG_FILE, status: 'modified', patch: `@@ -1,2 +1 @@\n ${line(event({ id: 'a' }))}\n-${line(event({ id: 'b' }))}` };
  assert.ok(processChangeProblems([removedLine]).some((m) => /append-only/.test(m)));
  assert.ok(processChangeProblems([{ filename: LOG_FILE, status: 'removed', patch: `-${line(event())}` }]).some((m) => /append-only/.test(m)));
  assert.ok(processChangeProblems([{ filename: 'tmp/old.jsonl', previous_filename: LOG_FILE, status: 'renamed' }]).some((m) => /append-only/.test(m)));
});

test('АН-11 sec: a truncated file list without a new event does not pass', () => {
  assert.equal(processChangeProblems([{ filename: 'apps/x.ts', status: 'modified' }], { truncated: true }).length, 1);
});

test('АН-11 sec: an event id that repeats an earlier one is a broken log (else its closing line hides it)', () => {
  const log = [line(event({ id: 'A' })), line({ check: 'A', date: '2027-01-17', result: 'так' }), line(event({ id: 'A', date: '2027-02-01', checkOn: '2027-03-01' }))].join('\n');
  assert.equal(parseLog(log).errors.length, 1);
});

test('АН-11 sec: a log the daily check cannot read is a violation, not silence', () => {
  const { findings } = evaluate({ now: '2027-01-17T06:00:00Z', processChanges: null });
  assert.equal(findings.filter((f) => f.rule === 'АН-11' && f.severity === 'violation').length, 1);
});
