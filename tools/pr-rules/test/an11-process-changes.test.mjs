// АН-11 (release-dev-analytics.md, row A8): the process change log with an expectation. One test per criterion.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkDescription } from '../lib/description.mjs';
import { evaluate } from '../lib/daily.mjs';
import { LOG_FILE, dueEvents, parseLog, processChangeProblems } from '../lib/process-changes.mjs';

const event = (o = {}) => ({
  id: 'PC-1', date: '2026-12-17', change: 'новий крок', effect: 'менше кіл', metric: 'rounds на PR', checkOn: '2027-01-17', ...o,
});
const patchOf = (...objs) => objs.map((o) => `+${typeof o === 'string' ? o : JSON.stringify(o)}`).join('\n');
const logFile = (...objs) => ({ filename: LOG_FILE, status: 'modified', patch: `@@ -1 +1,2 @@\n ${JSON.stringify(event({ id: 'old' }))}\n${patchOf(...objs)}` });

test('АН-11: a PR that changes AGENTS.md, .claude/ or docs/process/ without a new event fails', () => {
  for (const filename of ['AGENTS.md', '.claude/skills/x/SKILL.md', 'docs/process/sp.md']) {
    const p = processChangeProblems([{ filename, status: 'modified', patch: '+x' }]);
    assert.equal(p.length, 1, filename);
    assert.match(p[0], /adds no new event/);
  }
  assert.deepEqual(processChangeProblems([{ filename: 'tools/x.mjs', status: 'modified' }]), [], 'other files are not asked');
});

test('АН-11: with a valid new event in the log the same PR passes', () => {
  const files = [{ filename: 'AGENTS.md', status: 'modified', patch: '+x' }, logFile(event())];
  assert.deepEqual(processChangeProblems(files), []);
  // The log alone is a change of docs/process/ that is itself the event.
  assert.deepEqual(processChangeProblems([logFile(event())]), []);
});

test('АН-11: an event needs the expected effect, the metric and a check date later than its date', () => {
  for (const [bad, re] of [
    [{ effect: '' }, /effect/],
    [{ metric: ' ' }, /metric/],
    [{ checkOn: undefined }, /checkOn/],
    [{ checkOn: '2026-12-17' }, /later/],
    [{ checkOn: '2027-02-30' }, /checkOn/],
    [{ id: '' }, /id/],
  ]) {
    const p = processChangeProblems([{ filename: 'AGENTS.md', status: 'modified', patch: '+x' }, logFile(event(bad))]);
    assert.ok(p.some((m) => re.test(m)), JSON.stringify(bad));
    assert.ok(p.some((m) => /adds no new event/.test(m)), 'an invalid event is no event');
  }
  assert.ok(processChangeProblems([logFile('not json')])[0].includes('not valid JSON'));
});

test('АН-11: a closing line is not a new event', () => {
  const files = [{ filename: '.claude/x.md', status: 'modified', patch: '+x' }, logFile({ check: 'old', date: '2027-01-17', result: 'ok' })];
  assert.match(processChangeProblems(files).join(), /adds no new event/);
});

test('АН-11: the description check applies the rule (and only when it is given the files)', () => {
  const body = [
    '## Requirement', '', 'x', '', '## Acceptance criteria covered', '', '| A | B |', '| --- | --- |', '| 1 | t |', '',
    '## How it was tested', '', '- [x] run', '', 'Вид роботи: накладні', 'SP: 3 (P10 180 · P50 400 · P90 900 рядків)', '',
    '## Sensitive areas touched', '', '- [x] n/a',
  ].join('\n');
  const run = (files) => checkDescription({ title: 'PRC-02: x', body, ids: new Set(['PRC-02']), files, labels: ['owner-decision'] });
  const withoutEvent = run([{ filename: 'docs/process/directions.json', status: 'modified', patch: '+x' }]);
  assert.ok(withoutEvent.some((m) => /process change|changes the process/.test(m)));
  assert.ok(!run([{ filename: 'docs/process/directions.json', status: 'modified', patch: '+x' }, logFile(event())]).some((m) => /changes the process/.test(m)));
});

test('АН-11 reminder: on the check date an unclosed event is due; before it, or once closed, not', () => {
  const log = [event(), event({ id: 'PC-2', checkOn: '2027-03-01' }), event({ id: 'PC-3', checkOn: '2027-01-10' })].map((o) => JSON.stringify(o)).join('\n');
  assert.deepEqual(dueEvents(log, '2027-01-16').map((e) => e.id), ['PC-3']);
  assert.deepEqual(dueEvents(log, '2027-01-17').map((e) => e.id), ['PC-3', 'PC-1'], 'on the day itself');
  const closed = `${log}\n${JSON.stringify({ check: 'PC-3', date: '2027-01-11', result: 'так' })}`;
  assert.deepEqual(dueEvents(closed, '2027-01-17').map((e) => e.id), ['PC-1']);
});

test('АН-11 reminder: the daily check turns a due event into a finding, a broken line into a violation', () => {
  const input = { now: '2027-01-17T06:00:00Z', processChanges: `${JSON.stringify(event())}\n{broken` };
  const { findings, summary } = evaluate(input);
  assert.equal(findings.filter((f) => f.rule === 'АН-11' && f.severity === 'stale').length, 1);
  assert.equal(findings.filter((f) => f.rule === 'АН-11' && f.severity === 'violation').length, 1);
  assert.equal(summary.stale, 1);
  assert.deepEqual(evaluate({ now: '2027-01-17T06:00:00Z' }).findings, [], 'a replayed input without the log is unchanged');
  assert.equal(parseLog('').errors.length, 0);
});
