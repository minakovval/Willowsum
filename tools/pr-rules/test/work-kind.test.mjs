// CICD-01 FR 2, owner decision 2026-12-07: one «Вид роботи:» line in every PR body.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { checkDescription } from '../lib/description.mjs';
import { readWorkKind, WORK_KINDS, workKindProblems } from '../lib/work-kind.mjs';

const template = fs.readFileSync(new URL('../../../.github/pull_request_template.md', import.meta.url), 'utf8');
const BODY = (line) =>
  [
    '## Requirement', 'docs/requirements/cicd/CICD-01.poc.md',
    '## Acceptance criteria covered', '- FR 2 → `tools/pr-rules/test/work-kind.test.mjs`',
    '## Size estimate (SP)', 'SP: 2 (P10 100 · P50 200 · P90 400 рядків)', line,
    '## How it was tested', '- [x] `node --test tools/pr-rules`',
    '## Sensitive areas touched', '- [x] Pipeline',
  ].join('\n');
const check = (body) => checkDescription({ title: 'CICD-01: x', body, ids: new Set(['CICD-01']), sensitive: { sensitive: true, categories: ['pipeline'] } });

test('owner decision 2026-12-07: a PR body without «Вид роботи:» fails the description check', () => {
  const problems = check(BODY(''));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /no «Вид роботи: робота \| дефект \| накладні \| зміна обсягу»/);
});

test('owner decision 2026-12-07: each of the four values passes; list marker and bold are allowed', () => {
  assert.deepEqual(WORK_KINDS, ['робота', 'дефект', 'накладні', 'зміна обсягу']);
  for (const v of WORK_KINDS) {
    assert.deepEqual(check(BODY(`Вид роботи: ${v}`)), [], v);
    assert.equal(readWorkKind(BODY(`Вид роботи: ${v}`)).value, v);
  }
  assert.equal(readWorkKind('- Вид роботи: дефект').value, 'дефект');
  assert.equal(readWorkKind('**Вид роботи:** накладні  ').value, 'накладні');
});

test('owner decision 2026-12-07: a value off the list, a missing colon or two lines fail', () => {
  for (const line of ['Вид роботи: інше', 'Вид роботи: робота, дефект', 'Вид роботи накладні', 'Вид роботи:', 'Вид роботи: `робота`']) {
    assert.match(workKindProblems(BODY(line)).join(''), /is not «Вид роботи:/, line);
  }
  assert.match(workKindProblems(BODY('Вид роботи: робота\nВид роботи: дефект')).join(''), /2 «Вид роботи» lines/);
  assert.match(workKindProblems(BODY(`Вид роботи: ${'робота '.repeat(40)}`)).join(''), /is not/);
});

test('owner decision 2026-12-07: lines in an HTML comment or a code fence are not read; the bare template fails', () => {
  assert.equal(readWorkKind(BODY('<!-- Вид роботи: робота -->')).value, null);
  assert.equal(readWorkKind(BODY('```\nВид роботи: робота\n```')).value, null);
  assert.match(workKindProblems(template).join(''), /no «Вид роботи:/);
  assert.deepEqual(workKindProblems(template.replace('## Size estimate (SP)', '## Size estimate (SP)\n\nВид роботи: робота')), []);
});

test('owner decision 2026-12-07: case and wide spacing are strict; a wrong-case label is named, not «no line»', () => {
  assert.equal(readWorkKind('Вид роботи: Робота').value, null);
  assert.equal(readWorkKind('Вид роботи:      робота').value, null);
  assert.equal(readWorkKind('Вид роботи: робота\u00a0').value, null);
  assert.equal(readWorkKind('Вид роботи:  робота  ').value, 'робота');
  assert.equal(readWorkKind('Вид роботи:\tробота').value, 'робота');
  assert.match(workKindProblems('вид роботи: робота').join(''), /The line «вид роботи: робота» is not «Вид роботи:.*e\.g\. «Вид роботи: робота»/);
  assert.match(workKindProblems('ВИД РОБОТИ: робота\nВид роботи: робота').join(''), /2 «Вид роботи» lines/);
});

// security-review 6220816808 (mutants M4, M6): the anchors of LINE and the lookahead of CANDIDATE.
test('owner decision 2026-12-07: a valid line inside another «Вид роботи» line does not count', () => {
  for (const line of ['Вид роботи Вид роботи: робота', 'Вид роботи: інше Вид роботи: дефект', '**Вид роботи** - Вид роботи: накладні']) {
    assert.equal(readWorkKind(BODY(line)).value, null, line);
    assert.match(workKindProblems(BODY(line)).join(''), /is not «Вид роботи:/, line);
  }
});

test('owner decision 2026-12-07: a word that only starts with «Вид роботи» is not a second line', () => {
  const body = BODY('Вид роботи: дефект\nВид роботизованої лінії: не читається');
  assert.equal(readWorkKind(body).value, 'дефект');
  assert.deepEqual(workKindProblems(body), []);
});

test('owner decision 2026-12-11: a body without the SP line fails the description check for every «Вид роботи»', () => {
  for (const v of WORK_KINDS) {
    const noSp = BODY(`Вид роботи: ${v}`).replace('SP: 2 (P10 100 · P50 200 · P90 400 рядків)\n', '');
    const found = check(noSp);
    assert.equal(found.length, 1, `${v}: ${found.join(' | ')}`);
    assert.match(found[0], /Every PR is estimated \(owner decision 2026-12-11\)/, v);
  }
});
