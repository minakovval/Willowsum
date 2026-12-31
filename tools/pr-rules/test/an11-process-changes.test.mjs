// АН-11 (release-dev-analytics.md, row A8): the process change log with an expectation. One test per criterion.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkDescription } from '../lib/description.mjs';
import { evaluate } from '../lib/daily.mjs';
import { LOG_FILE, parseLog, processChangeProblems } from '../lib/process-changes.mjs';

const event = (o = {}) => ({
  id: 'PC-1', date: '2026-12-17', change: 'новий крок', effect: 'менше кіл', metric: 'rounds на PR', checkOn: '2027-01-17', ...o,
});
const patchOf = (...objs) => objs.map((o) => `+${typeof o === 'string' ? o : JSON.stringify(o)}`).join('\n');
const logFile = (...objs) => ({ filename: LOG_FILE, status: 'modified', patch: `@@ -1 +1,2 @@\n ${JSON.stringify(event({ id: 'old' }))}\n${patchOf(...objs)}` });

test('АН-11: a PR that changes AGENTS.md, .claude/ or docs/process/ needs no new event', () => {
  for (const filename of ['AGENTS.md', '.claude/skills/x/SKILL.md', 'docs/process/sp.md']) {
    assert.deepEqual(processChangeProblems([{ filename, status: 'modified', patch: '+x' }]), [], filename);
  }
});

test('АН-11: a valid new event in the log passes', () => {
  assert.deepEqual(processChangeProblems([logFile(event())]), []);
  assert.deepEqual(processChangeProblems([logFile({ check: 'old', date: '2027-01-17', result: 'ok' })]), []);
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
    const p = processChangeProblems([logFile(event(bad))]);
    assert.ok(p.some((m) => re.test(m)), JSON.stringify(bad));
  }
  assert.ok(processChangeProblems([logFile('not json')])[0].includes('not valid JSON'));
});

test('АН-11: the description check applies the rule (and only when it is given the files)', () => {
  const body = [
    '## Requirement', '', 'x', '', '## Acceptance criteria covered', '', '| A | B |', '| --- | --- |', '| 1 | t |', '',
    '## How it was tested', '', '- [x] run', '', 'Вид роботи: накладні', 'SP: 3 (P10 180 · P50 400 · P90 900 рядків)', '',
    '## Sensitive areas touched', '', '- [x] n/a',
  ].join('\n');
  const run = (files) => checkDescription({ title: 'PRC-02: x', body, ids: new Set(['PRC-02']), files, labels: ['owner-decision'] });
  const bad = run([logFile('not json')]);
  assert.ok(bad.some((m) => /not valid JSON/.test(m)));
  assert.ok(!run([{ filename: 'docs/process/directions.json', status: 'modified', patch: '+x' }]).some((m) => /change-log/.test(m)));
});

test('АН-11: the daily check reports a broken line, not a check date that has come', () => {
  const input = { now: '2027-01-17T06:00:00Z', processChanges: `${JSON.stringify(event())}\n{broken` };
  const { findings, summary } = evaluate(input);
  assert.deepEqual(findings.filter((f) => f.rule === 'АН-11').map((f) => f.severity), ['violation']);
  assert.equal(summary.stale, 0);
  assert.deepEqual(evaluate({ now: '2027-01-17T06:00:00Z' }).findings, [], 'a replayed input without the log is unchanged');
  assert.equal(parseLog('').errors.length, 0);
});
