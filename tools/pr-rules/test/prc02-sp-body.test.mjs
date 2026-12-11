// PRC-02 (owner decision 2026-12-03, SP standard, sections 1–3): the PR description check reads the SP line.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { checkDescription } from '../lib/description.mjs';
import { readSp, requiredFor, spProblems } from '../lib/sp-line.mjs';
import * as report from '../../token-report/records.mjs';

const ids = new Set(['PRC-02']);
const base = [
  '## Requirement', '', 'docs/requirements/prc/PRC-02.md', '',
  '## Acceptance criteria covered', '', '| A | B |', '| --- | --- |', '| FR 1 | t |', '',
  '## How it was tested', '', '- [x] run', '',
  'Вид роботи: накладні', '',
  '## Sensitive areas touched', '', '- [x] pipeline',
].join('\n');
const SP = 'SP: 5 (P10 600 · P50 1 000 · P90 1 800 рядків)';
const W3 = 'Рядок плану: poc-wave-3.md №31';
const problems = (extra) => checkDescription({ title: 'PRC-02: x', ids, body: `${base}\n\n${extra}` });

test('PRC-02 SP line: a valid line is read as integers', () => {
  assert.deepEqual(readSp(SP).value, { sp: 5, p10: 600, p50: 1000, p90: 1800 });
  assert.deepEqual(readSp(`- **SP:** 3 (P10 200; P50 400; P90 700)`).value, { sp: 3, p10: 200, p50: 400, p90: 700 });
});

test('PRC-02 SP line: the same parser serves token-report (one place)', () => {
  assert.equal(report.readSp, readSp);
});

test('PRC-02 SP line: a wave-3 PR without the line is an error', () => {
  assert.ok(problems(W3).some((p) => /No «SP: N \(P10/.test(p)));
});

test('owner decision 2026-12-11: every PR is estimated — a PR without a plan row, or of an older wave, fails without the line', () => {
  for (const extra of ['', 'Рядок плану: poc-wave-2.md №14']) {
    const found = problems(extra);
    assert.equal(found.length, 1, extra);
    assert.match(found[0], /Every PR is estimated \(owner decision 2026-12-11\)/);
    assert.match(found[0], /blind estimate/);
  }
  assert.deepEqual(problems(SP), [], 'a process PR with its own estimate and no plan row passes');
  assert.deepEqual(spProblems(SP).problems, []);
});

test('PRC-02 SP line: a wave-3 PR with a valid line passes; wave 10 also requires it', () => {
  assert.deepEqual(problems(`${W3}\n${SP}`), []);
  assert.equal(requiredFor('Рядок плану: poc-wave-10.md №1'), true);
  assert.equal(requiredFor('Рядок плану: poc-wave-2.md №1'), false);
  assert.equal(requiredFor('Рядок плану: poc-wave-3.md.evil №1'), false, 'strict file name');
  assert.equal(requiredFor('**Рядок плану:** poc-wave-3.md №1'), true, 'bold label, as **SP:** is accepted');
  assert.equal(requiredFor('- Рядок плану: docs/plans/poc-wave-3.md №1'), true, 'path form');
});

test('PRC-02 SP line: the plan row names poc-wave-N.md (waves 1–3) or wave-N.md (new plans)', () => {
  assert.equal(requiredFor('Рядок плану: wave-4.md №2'), true);
  assert.equal(requiredFor('Рядок плану: docs/plans/wave-12.md №1'), true, 'path form');
  assert.equal(requiredFor('**Рядок плану:** wave-3.md №1'), true);
  assert.equal(requiredFor('Рядок плану: wave-2.md №1'), false, 'waves 1–2 predate the rule under either name');
  assert.equal(requiredFor('Рядок плану: wave-4.md.evil №1'), false, 'strict file name');
  assert.equal(requiredFor('Рядок плану: xwave-4.md №1'), false);
  assert.equal(requiredFor('Рядок плану: poc-poc-wave-4.md №1'), false);
  assert.ok(problems('Рядок плану: wave-4.md №2').some((p) => /No «SP: N \(P10/.test(p)), 'a wave-4 PR without the SP line fails');
  assert.deepEqual(problems(`Рядок плану: wave-4.md №2\n${SP}`), []);
});

test('PRC-02 SP line: a malformed line is an error also for a PR without a plan row', () => {
  for (const bad of [
    'SP: 5 (P10 600 · P50 1 000)',
    'SP: 5 (P10 600 · P50 1 000 · P90 1 800 рядків) extra',
    'SP: 5.5 (P10 600 · P50 1 000 · P90 1 800)',
    'SP: 5 (P10 6.5 · P50 1 000 · P90 1 800)',
    'SP: 5 (P10 -1 · P50 1 000 · P90 1 800)',
    'SP: 4 (P10 600 · P50 1 000 · P90 1 800)',
    'SP: 5 (P10 0 · P50 1 000 · P90 1 800)',
    'SP: 5 (P10 2 000 · P50 1 000 · P90 1 800)',
    'SP: 5 (P10 600 · P50 1 000 · P90 99999999999)',
    'SP: 5 (P10 600 · P50 1 000 · P90 2 000 000)',
    'SP: <N> (P10 a · P50 b · P90 c рядків)',
  ]) {
    assert.ok(problems(bad).length > 0, `must fail: ${bad}`);
    assert.equal(readSp(bad).value, null, bad);
  }
});

test('PRC-02 SP line: two SP lines are ambiguous, an error', () => {
  assert.ok(problems(`${SP}\n${SP}`).some((p) => /more than one/.test(p)));
});

test('PRC-02 SP line: lines in a code fence or an HTML comment are not read', () => {
  assert.deepEqual(problems(`<!-- SP: 5 (P10 1 · P50 2 -->\n\`\`\`\nSP: oops\n\`\`\`\n${SP}`), []);
  assert.ok(problems(`${W3}\n<!-- ${SP} -->`).some((p) => /No «SP/.test(p)), 'a comment does not satisfy a wave-3 PR');
  assert.ok(problems(`${W3}\n<!--\n${SP}\n-->`).some((p) => /No «SP/.test(p)), 'nor a line inside a multi-line comment');
  assert.deepEqual(problems(`<!--\nSP: <N> (P10 <a> · P50 <b> · P90 <c> рядків)\n-->\n${SP}`), [], 'the template comment is not an SP line');
  assert.ok(problems('<!--\nSP: <N> (P10 <a> · P50 <b> · P90 <c> рядків)\n-->').some((p) => /No «SP/.test(p)), 'nor does it stand in for one');
});

test('PRC-02 SP line: an SP off the standard for P50 is a warning, not an error', () => {
  const off = 'SP: 8 (P10 600 · P50 1 000 · P90 1 800 рядків)';
  assert.deepEqual(problems(`${W3}\n${off}`), []);
  assert.match(spProblems(`${W3}\n${off}`).warnings[0], /differs from the standard/);
});

test('PRC-02 SP line: the parser is linear on hostile input', () => {
  const t = Date.now();
  readSp(`SP: 5 (P10 ${'1 '.repeat(50000)}x`);
  readSp(`SP: 5 (P10 ${'9'.repeat(100000)}`);
  readSp(`${'SP: '.repeat(30000)}`);
  readSp(`${' '.repeat(100000)}SP: 5`);
  assert.ok(Date.now() - t < 500, `took ${Date.now() - t} ms`);
});

test('PRC-02 SP line: many unclosed HTML comments are read in linear time', () => {
  const t = Date.now();
  spProblems('<!--'.repeat(16000));
  assert.ok(Date.now() - t < 200, `took ${Date.now() - t} ms`);
  assert.ok(problems(`${W3}\n<!-- ${SP}`).some((p) => /No «SP/.test(p)), 'an unclosed comment hides the rest');
});

test('PRC-02 SP line: an older plan row placed first does not lift the rule for a wave-3 PR', () => {
  assert.equal(requiredFor(`Рядок плану: poc-wave-2.md №1\n${W3}`), true);
});

test('PRC-02 SP line: the template names the line and the form', () => {
  const tpl = fs.readFileSync(new URL('../../../.github/pull_request_template.md', import.meta.url), 'utf8');
  assert.match(tpl, /SP: <N> \(P10 <a> · P50 <b> · P90 <c> рядків\)/);
  assert.match(tpl, /Рядок плану:/);
});
