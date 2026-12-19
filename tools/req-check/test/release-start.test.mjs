// Створено: 2026-12-18
// plan-release §4a (owner, 2026-12-18): the table «Перед стартом» of a release card, its contradictions with the views
// and the register, and `--release-ready <key|all>`. Synthetic cards only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { parseStartTable, releasePassed, startProblems } from '../lib/release-start.mjs';
import { main, releaseErrorCount } from '../index.mjs';

const ITEMS = ['Картка затверджена', 'AC і EC з «(FR n)»', 'Вичищення вимог злито', 'Питання власнику', 'Дизайн', 'Юридичне і зовнішнє'];
const EVIDENCE = ['#10', 'авто', '#11', 'авто', 'борд S-1', ''];
const card = (states = ['так', 'так', 'так', 'так', 'так', 'не стосується — немає умов'], evidence = EVIDENCE) =>
  ['# Реліз x', '', '## Перед стартом', '', '| № | Пункт | Стан | Доказ |', '|---|---|---|---|', ...states.map((s, i) => `| ${i + 1} | ${ITEMS[i]} | ${s} | ${evidence[i]} |`), '', '## Навіщо', ''].join('\n');
const VIEW_OK = ['# X-01', '', 'Джерело: журнал рішень.', '', '**Критерії приймання**', '1. **Given** a **When** b **Then** c. (FR 1)', '2. **Given** a **When** b **Then** c (FR 1, 2).', '', '**Граничні випадки**', '- [порожньо] Нуль рядків. (FR 2)', '', '**Права доступу.** Бачить Owner.', ''].join('\n');
const VIEW_BAD = ['# X-02', '', '**Критерії приймання**', '1. **Given** a **When** b **Then** c.', '', '**Граничні випадки**', '- Без посилання.', '- Перенесений рядок', '  (FR 3)', ''].join('\n');
const REGISTER = (status, type = 'Р', rel = 'x') => `| Q | Тип | Реліз | Вимоги | Питання | Варіанти | Потрібна до | Статус |\n|---|---|---|---|---|---|---|---|\n| Q-001 | ${type} | ${rel} | X-01 | ? | а) | старту | ${status} |\n`;
const views = (...texts) => texts.map((text, i) => ({ rel: `docs/requirements/x/X-0${i + 1}.x.md`, text }));

test('parseStartTable: six rows with state, reason and evidence; a passed release', () => {
  const { rows, errors } = parseStartTable(card());
  assert.deepEqual(errors, []);
  assert.equal(rows.length, 6);
  assert.deepEqual(rows[5], { n: 6, item: ITEMS[5], state: 'не стосується', reason: 'немає умов', evidence: '', line: 12 });
  assert.equal(releasePassed(rows), true);
  assert.equal(releasePassed(parseStartTable(card(['так', 'ні', 'так', 'так', 'так', 'не стосується — x'])).rows), false);
});

test('parseStartTable: malformed tables are errors that name the line', () => {
  assert.match(parseStartTable('# Реліз\n').errors[0], /no section «## Перед стартом»/);
  assert.match(parseStartTable(`${card()}\n${card()}`).errors[0], /^line \d+: a second section/);
  assert.match(parseStartTable(card().replace(/\| 6 \|.*\n/, '')).errors.join(), /line 5: 5 rows, expected 6/);
  assert.match(parseStartTable(card().replace('| 3 |', '| 4 |')).errors.join(), /line 9: «№» is «4», expected 3/);
  assert.match(parseStartTable(card(['так', 'так', 'так', 'так', 'так', 'не стосується'])).errors.join(), /line 12: «Стан» is «не стосується», expected/);
  assert.match(parseStartTable(card(['так', 'частково', 'так', 'так', 'так', 'не стосується — x'])).errors.join(), /line 8: «Стан» is «частково»/);
  assert.match(parseStartTable('## Перед стартом\n\nтекст\n').errors[0], /has no table/);
});

test('startProblems: a passed table that matches the views and the register has none', () => {
  const { rows } = parseStartTable(card());
  assert.deepEqual(startProblems({ rows, views: views(VIEW_OK), register: REGISTER('відповідь (2026-12-01)'), key: 'x' }), []);
});

test('startProblems: row 2 «так» with AC/EC lines without «(FR n)» names the count and the lines', () => {
  const { rows } = parseStartTable(card());
  const [p] = startProblems({ rows, views: views(VIEW_OK, VIEW_BAD), register: '', key: 'x' });
  // A continued EC is read to its last line; it ends with «(FR 3)».
  assert.equal(p, 'row 2 says «так», but 2 of 6 AC/EC in *.x.md do not end with «(FR n)»: docs/requirements/x/X-02.x.md:4, docs/requirements/x/X-02.x.md:7');
});

test('startProblems: row 2 «не стосується» while the views have AC/EC; «ні» is not a contradiction', () => {
  const na = parseStartTable(card(['так', 'не стосується — немає зрізів', 'так', 'так', 'так', 'не стосується — x'])).rows;
  assert.match(startProblems({ rows: na, views: views(VIEW_OK), register: '', key: 'x' }).join(), /row 2 says «не стосується», but \*\.x\.md have 3 AC\/EC/);
  assert.deepEqual(startProblems({ rows: na, views: [], register: '', key: 'x' }), []);
  const no = parseStartTable(card(['так', 'ні', 'так', 'так', 'так', 'не стосується — x'])).rows;
  assert.deepEqual(startProblems({ rows: no, views: views(VIEW_BAD), register: '', key: 'x' }), []);
});

test('startProblems: row 4 «так» with an open П or Р question of the release; У, answered and other releases do not count', () => {
  const { rows } = parseStartTable(card());
  assert.match(startProblems({ rows, views: [], register: REGISTER('відкрите'), key: 'x' }).join(), /row 4 says «так», but the register has open П\/Р questions for x: Q-001/);
  assert.match(startProblems({ rows, views: [], register: REGISTER('відкрите', 'П', 'y → x'), key: 'x' }).join(), /Q-001/);
  assert.deepEqual(startProblems({ rows, views: [], register: REGISTER('відкрите', 'У'), key: 'x' }), []);
  assert.deepEqual(startProblems({ rows, views: [], register: REGISTER('відкрите', 'Р', 'x-2'), key: 'x' }), []);
  assert.deepEqual(startProblems({ rows, views: [], register: REGISTER('за замовчуванням'), key: 'x' }), []);
});

test('startProblems: «так» needs a «Доказ»; row 3 needs a PR «#N»', () => {
  const { rows } = parseStartTable(card(undefined, ['', 'авто', 'журнал', 'авто', 'борд', '']));
  assert.deepEqual(startProblems({ rows, views: [], register: '', key: 'x' }), ['row 1 says «так» without a «Доказ»', 'row 3 says «так», but its «Доказ» names no merged PR «#N»']);
});

test('--release-ready: one key fails on «ні»; all fails only on contradictions and malformed tables', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-start-'));
  fs.mkdirSync(path.join(root, 'docs/plans'), { recursive: true });
  fs.mkdirSync(path.join(root, 'docs/requirements/x'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs/requirements/x/X-01.ok.md'), VIEW_OK);
  fs.writeFileSync(path.join(root, 'docs/requirements/00-general.md'), '## 0.6 Глосарій\n\n| Термін | Визначення | Не вживати |\n| --- | --- | --- |\n| А | б | |\n');
  fs.mkdirSync(path.join(root, 'docs/ux'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs/ux/screen-map.md'), '| ID | Вимоги |\n| --- | --- |\n| S-001 | Z-01 |\n'); // ПРЛ-15: row 5 «так» needs a screen map
  fs.writeFileSync(path.join(root, 'docs/plans/release-ok.md'), card());
  fs.writeFileSync(path.join(root, 'docs/plans/release-wait.md'), card(['так', 'ні', 'ні', 'так', 'так', 'не стосується — x']));
  fs.writeFileSync(path.join(root, 'docs/plans/release-old.md'), '# Реліз без чек-листа\n');
  const run = (...args) => {
    const out = [];
    const code = main(['--root', root, '--release-ready', ...args], (l) => out.push(l));
    return { code, out: out.join('\n') };
  };
  assert.deepEqual(run('ok'), { code: 0, out: run('ok').out });
  assert.match(run('ok').out, /release ok passed «Перед стартом»/);
  const wait = run('wait');
  assert.equal(wait.code, 1);
  assert.match(wait.out, /wait 2 AC і EC з «\(FR n\)»: ні/);
  assert.match(wait.out, /release wait has not passed «Перед стартом» \(rows 2, 3 «ні»\)/);
  assert.equal(run('all').code, 0);
  assert.doesNotMatch(run('all').out, /release old/);
  assert.match(run('old').out, /ERROR docs\/plans\/release-old\.md: no section/);
  fs.writeFileSync(path.join(root, 'docs/plans/release-bad.md'), card(['так', 'не стосується — немає зрізів', 'так', 'так', 'так', 'не стосується — x']));
  fs.writeFileSync(path.join(root, 'docs/requirements/x/X-01.bad.md'), VIEW_OK);
  const all = run('all', '--quiet');
  assert.equal(all.code, 1);
  assert.match(all.out, /ERROR docs\/plans\/release-bad\.md: row 2 says «не стосується»/);
  assert.doesNotMatch(all.out, /bad 1 Картка/);
  assert.throws(() => run('../x'), /not a release key/);
});

test('ПРЛ-16: row 3 «так» only while `--release <key>` gives 0 errors; the count comes from the public entry', () => {
  const { rows } = parseStartTable(card());
  assert.deepEqual(startProblems({ rows, views: [], register: '', key: 'x', qualityErrors: 0 }), []);
  assert.deepEqual(startProblems({ rows, views: [], register: '', key: 'x', qualityErrors: 2 }), ['row 3 says «так», but `--release x` finds 2 errors']);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-start-r7-'));
  fs.mkdirSync(path.join(root, 'docs/plans'), { recursive: true });
  fs.mkdirSync(path.join(root, 'docs/requirements/x'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs/requirements/00-general.md'), '## 0.6 Глосарій\n\n| Термін | Визначення | Не вживати |\n| --- | --- | --- |\n| А | б | |\n');
  // Row 5 is not «так» here: ПРЛ-15 (check 27) would otherwise need docs/ux/screen-map.md, which this fixture does not model.
  fs.writeFileSync(path.join(root, 'docs/plans/release-ok.md'), card(['так', 'так', 'так', 'так', 'не стосується — немає екранів', 'не стосується — немає умов']));
  fs.writeFileSync(path.join(root, 'docs/requirements/x/X-01.ok.md'), VIEW_OK.replace("c. (FR 1)", "c зазвичай. (FR 1)"));
  const out = [];
  assert.equal(main(['--root', root, '--release-ready', 'ok'], (l) => out.push(l)), 1);
  assert.match(out.join('\n'), /row 3 says «так», but `--release ok` finds 1 errors/);
  // ПРЛ-16 AC1: the public entry the description check calls gives the same count as `--release ok` prints.
  const printed = [];
  assert.equal(main(['--root', root, '--release', 'ok'], (l) => printed.push(l)), 1);
  assert.match(printed.join('\n'), /реліз ok: 1 помилок/);
  assert.equal(releaseErrorCount(root, 'ok'), 1);
  assert.throws(() => releaseErrorCount(root, 'nope'), /not in .* and has no docs\/plans\/release-nope\.md/);
  fs.writeFileSync(path.join(root, 'docs/requirements/x/X-01.ok.md'), VIEW_OK);
  assert.equal(main(['--root', root, '--release-ready', 'ok'], () => {}), 0);
  assert.equal(releaseErrorCount(root, 'ok'), 0);
});

test('ПРЛ-16 (#1969): a release with no slices counts one error, as `--release <key>` fails for it', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-noviews-'));
  fs.mkdirSync(path.join(root, 'docs/plans'), { recursive: true });
  fs.mkdirSync(path.join(root, 'docs/requirements/x'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs/requirements/00-general.md'), '## 0.6 Глосарій\n\n| Термін | Визначення | Не вживати |\n| --- | --- | --- |\n| А | б | |\n');
  fs.writeFileSync(path.join(root, 'docs/plans/release-empty.md'), card(['так', 'так', 'так', 'так', 'не стосується — немає екранів', 'не стосується — немає умов']));
  const printed = [];
  assert.equal(main(['--root', root, '--release', 'empty'], (l) => printed.push(l)), 1);
  assert.match(printed.join('\n'), /немає жодного зрізу \*\.empty\.md/);
  assert.equal(releaseErrorCount(root, 'empty'), 1);
  const out = [];
  assert.equal(main(['--root', root, '--release-ready', 'empty'], (l) => out.push(l)), 1);
  assert.match(out.join('\n'), /row 3 says «так», but `--release empty` finds 1 errors/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('ПРЛ-16 AC1: the description check (CI and `local`) passes `releaseErrorCount` to the release gate', () => {
  const src = fs.readFileSync(new URL('../../pr-rules/index.mjs', import.meta.url), 'utf8');
  assert.match(src, /^import \{ releaseErrorCount \} from '\.\.\/req-check\/index\.mjs';$/m);
  const calls = [...src.matchAll(/releaseGateProblems\(\{[^}]*\}\)/g)].map((m) => m[0]);
  assert.equal(calls.length, 2, 'description() and local()');
  for (const c of calls) assert.match(c, /\bqualityErrors\b/, c);
  assert.equal([...src.matchAll(/const qualityErrors = async \(key\) => releaseErrorCount\((ROOT|root), key\);/g)].length, 2);
});

test('ПРЛ-16 (security review #1965): releaseErrorCount counts the errors of `--release` and throws when it cannot run', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-count-'));
  fs.mkdirSync(path.join(root, 'docs/plans'), { recursive: true });
  fs.mkdirSync(path.join(root, 'docs/requirements/x'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs/requirements/00-general.md'), '## 0.6 Глосарій\n\n| Термін | Визначення | Не вживати |\n| --- | --- | --- |\n| А | б | |\n');
  fs.writeFileSync(path.join(root, 'docs/plans/release-ok.md'), card());
  fs.writeFileSync(path.join(root, 'docs/requirements/x/X-01.ok.md'), VIEW_OK.replace('c. (FR 1)', 'c зазвичай. (FR 1)'));
  const out = [];
  assert.equal(main(['--root', root, '--release', 'ok'], (l) => out.push(l)), 1);
  assert.equal(releaseErrorCount(root, 'ok'), 1); // the same count `--release ok` prints
  assert.match(out.join('\n'), /реліз ok: 1 помилок/);
  assert.throws(() => releaseErrorCount(root, 'nope'), /not in .* and has no docs\/plans\/release-nope\.md/);
  assert.throws(() => releaseErrorCount(root, '../x'), /not a release key/);
  fs.rmSync(path.join(root, 'docs/requirements/00-general.md'));
  assert.throws(() => releaseErrorCount(root, 'ok'), /00-general\.md not found/);
  fs.rmSync(root, { recursive: true, force: true });
});

