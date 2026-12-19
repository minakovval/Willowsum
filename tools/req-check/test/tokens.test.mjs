// Check 8 «tokens»: hex and px outside token tables (release ds, row A1 — docs/plans/release-ds.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { checkTokenValues, collectValues, lineValues, parseTokenBaseline, renderTokenBaseline, grownPairs } from '../lib/checks/tokens.mjs';
import { main } from '../index.mjs';
import { applyBaseline, makeBaseline } from '../lib/baseline.mjs';
import { corpus, req, card, collect, rules } from './helpers.mjs';

const BASELINE = 'tools/req-check/token-baseline.txt';
const run = (files, pairs = []) => collect(checkTokenValues, corpus(files), { pairs: new Set(pairs), file: BASELINE }).list;

test('A1 DoD: the value #123456 in a requirement is a req-check error', () => {
  const list = run({ 'bud/BUD-01.md': req('BUD-01', { body: 'Смуга кольору #123456 над карткою.' }) });
  assert.deepEqual(rules(list), ['token-literal']);
  assert.equal(list[0].severity, 'error');
  assert.equal(list[0].file, 'docs/requirements/bud/BUD-01.md');
  assert.equal(list[0].line, 11);
  assert.match(list[0].message, /hex colour #123456 outside a token table/);
});

test('A1: a px size outside a token table is an error; a screen width is the exception', () => {
  const list = run({ 'bud/BUD-01.md': req('BUD-01', { body: 'Відступ 16 px на ширині 1280 px; вікно 390 px і 768px; іконка 1,5 px.' }) });
  assert.deepEqual(list.map((f) => f.message.split(' outside')[0]), ['px size 16 px', 'px size 1,5 px']);
});

test('A1: a token table of the design-system module may hold values; its rows only, not the text after it', () => {
  const table = ['| Токен | Значення | Використання |', '| --- | --- | --- |', '| space-4 | 16 px | Поле |', '| [лише poc] brand | #0B2545 | Кнопка |', '', 'Після таблиці 24 px.'].join('\n');
  const typeScale = ['| Стиль | Шрифт | Розмір |', '| --- | --- | --- |', '| body | Inter | 16 / 24 px |'].join('\n');
  const list = run({ 'ds/DS-09.md': req('DS-09', { body: `${table}\n\n${typeScale}` }) });
  assert.deepEqual(list.map((f) => f.message.split(' outside')[0]), ['px size 24 px']);
  // The same table outside the ds module is not a token table.
  assert.equal(run({ 'bud/BUD-01.md': req('BUD-01', { body: table }) }).length, 3);
  // A table whose first column is not a token is not a token table either.
  assert.equal(run({ 'ds/DS-07.md': req('DS-07', { body: '| Крок | Токен | Світла |\n| --- | --- | --- |\n| 1 | brand | #0B2545 |' }) }).length, 1);
});

test('A1: issue numbers, anchors and words are not hex colours; #RGB and #RRGGBBAA are', () => {
  assert.deepEqual(lineValues('PR #123, #1857, [x](#fr-3), #abcdefg, a#ABCDEF').map((v) => v.value), []);
  assert.deepEqual(lineValues('#abc і #0b2545cc; 2px 4px').map((v) => v.value), ['#ABC', '#0B2545CC', '2 px', '4 px']);
});

test('A1: a grey shorthand of one repeated digit (#000, #333) and a backticked `#NNN` are hex colours; #179 is an issue', () => {
  assert.deepEqual(lineValues('Текст #333 на #000; рамка `#123`; PR #179 і #979.').map((v) => v.value), ['#333', '#000', '#123']);
  const list = run({ 'bud/BUD-01.md': req('BUD-01', { body: 'Підпис кольору #999.' }) });
  assert.deepEqual(list.map((f) => f.message.split(' outside')[0]), ['hex colour #999']);
});

test('A1: only the screen widths named in requirements are exceptions — 412, 414, 430, 1366 and 1920 px are sizes', () => {
  assert.deepEqual(lineValues('412 px, 414 px, 430 px, 1366 px, 1920 px; 360 px і 1440 px').map((v) => v.value), ['412 px', '414 px', '430 px', '1366 px', '1920 px']);
});

test('A1: a «file|value» baseline line accepts every occurrence of that value in that file, not in another file', () => {
  const files = {
    'bud/BUD-01.md': req('BUD-01', { body: 'Рамка #7B8494; рядок #7B8494; 12 px.' }),
    'bud/BUD-02.md': req('BUD-02', { body: 'Рамка #7B8494.' }),
  };
  const list = run(files, ['docs/requirements/bud/BUD-01.md|#7B8494', 'docs/requirements/bud/BUD-01.md|12 px']);
  assert.deepEqual(list.map((f) => [f.rule, f.file]), [['token-literal', 'docs/requirements/bud/BUD-02.md']]);
});

test('A1: the baseline only shrinks — a line no longer found is an error until it is removed', () => {
  const list = run({ 'bud/BUD-01.md': req('BUD-01', { body: 'Рамка `border-control`.' }) }, ['docs/requirements/bud/BUD-01.md|#7B8494']);
  assert.deepEqual(rules(list), ['token-baseline-stale']);
  assert.equal(list[0].file, BASELINE);
});

test('A1: a source is checked with its own line numbers and release tags; its generated views are not checked again', () => {
  const src = [
    ...card('DS-01', ['poc']).split('\n').filter((l, i, a) => i < a.length - 1),
    '',
    '## Джерело зрізів',
    '',
    '[poc] **Реліз:** poc · **Пріоритет:** S',
    '',
    '**Функціональні вимоги**',
    '#. [poc] Тло #FBFBFA.',
  ].join('\n');
  const c = corpus({ 'ds/DS-01.md': src, 'ds/DS-01.poc.md': '# DS-01@poc · Назва\n> Згенеровано з DS-01.md\n\nТло #FBFBFA.\n' });
  const values = collectValues(c);
  assert.deepEqual(values.map((v) => [v.file, v.value]), [['docs/requirements/ds/DS-01.md', '#FBFBFA']]);
  assert.equal(src.split('\n')[values[0].line - 1], '#. [poc] Тло #FBFBFA.');
});

test('A1: the baseline file round-trips: sorted unique lines under a comment header', () => {
  const text = renderTokenBaseline([
    { file: 'b.md', value: '#FFFFFF' },
    { file: 'a.md', value: '4 px' },
    { file: 'b.md', value: '#FFFFFF' },
  ]);
  assert.deepEqual([...parseTokenBaseline(text)], ['a.md|4 px', 'b.md|#FFFFFF']);
  assert.deepEqual(grownPairs(new Set(['a.md|4 px']), parseTokenBaseline(text)), ['b.md|#FFFFFF']);
});

const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd, stdio: 'pipe', encoding: 'utf8' });

test('A1: --check-token-baseline fails when the list gains a line the base does not have (the CI step)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tokens-'));
  try {
    const file = path.join(root, BASELINE);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const logs = [];
    const check = () => main(['--check-token-baseline', 'base', '--root', root], (l) => logs.push(l));
    git(root, 'init', '-q');
    fs.writeFileSync(file, '# header\na.md|4 px\nb.md|#FFFFFF\n');
    git(root, 'add', '.');
    git(root, 'commit', '-qm', 'base');
    git(root, 'tag', 'base');
    fs.writeFileSync(file, '# header\na.md|4 px\n');
    assert.equal(check(), 0, 'a shorter list passes');
    fs.writeFileSync(file, '# header\na.md|4 px\nb.md|#FFFFFF\nc.md|#123456\n');
    assert.equal(check(), 1, 'a new line fails');
    assert.ok(logs.some((l) => l.includes('«c.md|#123456» is not on base')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('A1: the repository baseline is sorted, unique and in «file|value» form', () => {
  const here = path.dirname(new URL(import.meta.url).pathname);
  const text = fs.readFileSync(path.join(here, '..', 'token-baseline.txt'), 'utf8');
  const lines = text.split('\n').filter((l) => l && !l.startsWith('# '));
  assert.deepEqual(lines, [...new Set(lines)].sort());
  for (const l of lines) assert.match(l, /^docs\/requirements\/[^|]+\.md\|(?:#[0-9A-F]{3,8}|\d+(?:,\d+)? px)$/u);
});

test('A1: a tokens error never goes into baseline.json — only token-baseline.txt accepts a value, and it only shrinks', () => {
  const list = run({ 'bud/BUD-01.md': req('BUD-01', { body: 'Смуга кольору #123456 над карткою.' }) });
  assert.deepEqual(makeBaseline(list).findings, []);
  const { findings } = applyBaseline(list, { findings: list.map((f) => ({ id: f.id })) });
  assert.deepEqual(findings.map((f) => [f.rule, Boolean(f.baselined)]), [['token-literal', false]]);
});
