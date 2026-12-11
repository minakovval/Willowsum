// PRC-02, owner decision 2026-12-11: `owner-decision` needs the owner's line in CI; «Технічне рішення» cites a review.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkDescription } from '../lib/description.mjs';
import { decisionProblems, hasOwnerDecisionLine, technicalDecisions } from '../lib/decision-lines.mjs';

const BASE = [
  'Вид роботи: робота', 'SP: 2 (P10 100 · P50 200 · P90 400 рядків)',
  '## Requirement', 'docs/requirements/prc/PRC-02.md',
  '## Acceptance criteria covered', '| a | b |', '| --- | --- |', '| FR | `t` |',
  '## How it was tested', '- [x] node --test',
  '## Sensitive areas touched', '- [x] Pipeline',
];
const check = (extra, opts = {}) =>
  checkDescription({ title: 'PRC-02: x', body: [...BASE, ...extra].join('\n'), ids: new Set(['PRC-02']), sensitive: { sensitive: true, categories: ['pipeline'] }, ...opts });
const TECH = 'Технічне рішення (2026-12-11; схвалено незалежним рецензентом, review 123): TLS на nginx; бо так.';

test('owner decision 2026-12-11: label owner-decision without «Рішення власника (дата): …» fails the description check', () => {
  assert.match(check([], { labels: ['owner-decision'] }).join(''), /Рішення власника \(YYYY-MM-DD\)/);
  assert.deepEqual(check(['Рішення власника (2026-12-11): схвалено X'], { labels: ['owner-decision'] }), []);
});

test('owner decision 2026-12-11: the rule also fires from the changed files, before the label is set', () => {
  const files = [{ filename: '.claude/skills/deploy/SKILL.md', patch: '+x' }];
  assert.match(check([], { files }).join(''), /Рішення власника/);
  assert.deepEqual(check([], { files: [{ filename: 'tools/x.mjs' }] }), []);
});

test('owner decision 2026-12-11: a line without date, colon or text, or only in code or a quote, is no owner decision', () => {
  for (const l of ['Рішення власника (: x', 'Рішення власника (2026-12-11):', 'Рішення власника (2026-13-11): x', '> Рішення власника (2026-12-11): x', '```\nРішення власника (2026-12-11): x\n```']) {
    assert.equal(hasOwnerDecisionLine(l), false, l);
  }
  assert.equal(hasOwnerDecisionLine('- **Рішення власника (2026-12-11):** схвалено'), true);
});

test('owner decision 2026-12-11: no owner-decision label and no technical line: nothing is required', () => {
  assert.deepEqual(check(['Рішення ведучого (2026-12-11; власник не схвалював; вага: дрібне; PRC-02): x; бо y.']), []);
});

test('owner decision 2026-12-11: a «Технічне рішення» line must cite a review id', () => {
  assert.deepEqual(check([TECH]), []);
  for (const l of ['Технічне рішення (2026-12-11): x', 'Технічне рішення (2026-12-11; схвалено незалежним рецензентом): x', 'Технічне рішення (2026-12-11; схвалено незалежним рецензентом, review abc): x']) {
    assert.match(check([l]).join(''), /needs the number of the review/, l);
  }
});

test('owner decision 2026-12-11: the cited review id must be a review on this PR when the ids are known', () => {
  assert.equal(technicalDecisions(TECH).ok[0].reviewId, '123');
  assert.deepEqual(check([TECH], { reviewIds: new Set(['123']) }), []);
  assert.match(check([TECH], { reviewIds: new Set(['999']) }).join(''), /review 123, but it is not a review on this PR/);
});

test('owner decision 2026-12-11: without review ids (local check) only the format is checked', () => {
  assert.deepEqual(decisionProblems(TECH, {}), []);
});
