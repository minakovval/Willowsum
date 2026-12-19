// Створено: 2026-12-18
// ПРЛ-15 (docs/plans/release-dev-rules.md): check 27, row 5 of «Перед стартом». Synthetic repository only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { main } from '../index.mjs';
import { boardErrors, exclusionLines, screenRows, viewIds } from '../lib/release-check-boards.mjs';

const ITEMS = ['Картка затверджена', 'AC і EC з «(FR n)»', 'Вичищення вимог злито', 'Питання власнику', 'Дизайн', 'Юридичне і зовнішнє'];
const card = (row5 = 'так') =>
  ['# Реліз x', '', '## Перед стартом', '', '| № | Пункт | Стан | Доказ |', '|---|---|---|---|', ...['так', 'не стосується — x', 'ні', 'не стосується — x', row5, 'не стосується — x'].map((s, i) => `| ${i + 1} | ${ITEMS[i]} | ${s} | ${s === 'так' ? 'борд' : ''} |`), ''].join('\n');
const MAP = ['# Карта', '', '| ID | Тип | Назва | Маршрут | Батьківський розділ | Реліз | Вимоги | Стани | Ролі |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  '| S-025 | dialog | Меню «+ Додати» | — | L0 | PoC | UX-09, BUD-11 | — | Ow |',
  '| S-026 | dialog | Інший реліз | — | L0 | PoC | FIN-03 | — | Ow |', ''].join('\n');
const canvas = (title) => JSON.stringify({ v: 3, boards: { 'Add.dc.html': { title, page: 'shell', w: 1, h: 1, x: 0, y: 0 } } });

function run(files, argv = ['--release-ready', 'all']) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prl15-'));
  try {
    for (const [rel, text] of Object.entries({ 'docs/ux/screen-map.md': MAP, 'docs/requirements/bud/BUD-11.x.md': '# BUD-11@x\n', ...files })) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), text);
    }
    const out = [];
    const code = main(['--root', root, ...argv], (l) => out.push(l));
    return { code, out };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('ПРЛ-15 AC1: S-025 with BUD-11 and an approved board passes row 5', () => {
  const { code, out } = run({ 'docs/plans/release-x.md': card(), 'design/canvas/canvas.json': canvas('S-025 Меню «+ Додати»') });
  assert.equal(code, 0, out.join('\n'));
  assert.ok(!out.some((l) => /S-025/.test(l) && /ERROR/.test(l)));
});

test('ПРЛ-15 AC1: a board in «Архів» counts as approved', () => {
  const { code } = run({ 'docs/plans/release-x.md': card(), 'design/canvas/canvas.json': canvas('S-025 Меню «+ Додати» · Архів') });
  assert.equal(code, 0);
});

test('ПРЛ-15 AC2: only a «Пропозиція» board: error with the screen-map line, exit 1', () => {
  const { code, out } = run({ 'docs/plans/release-x.md': card(), 'design/canvas/canvas.json': canvas('S-025 Меню «+ Додати» · Пропозиція') });
  assert.equal(code, 1);
  assert.ok(out.some((l) => /^ERROR .*row 5 says «так», but docs\/ux\/screen-map\.md:5 критерій 27: рядок 5: S-025 без затвердженої дошки$/.test(l)), out.join('\n'));
  assert.ok(!out.some((l) => /S-026/.test(l)), 'a screen of another release is not checked');
});

test('ПРЛ-15 AC2: no board at all is the same error; row 5 not «так» is not blocked by it', () => {
  assert.equal(run({ 'docs/plans/release-x.md': card() }).code, 1);
  const { out } = run({ 'docs/plans/release-x.md': card('ні') });
  assert.ok(!out.some((l) => /критерій 27/.test(l)));
});

test('ПРЛ-15 AC2: a single key fails the same way', () => {
  const { code } = run({ 'docs/plans/release-x.md': card() }, ['--release-ready', 'x']);
  assert.equal(code, 1);
});

test('ПРЛ-15: pure helpers read the table and the view names', () => {
  assert.deepEqual(screenRows(MAP).map((r) => [r.screen, r.line, r.reqs]), [['S-025', 5, ['UX-09', 'BUD-11']], ['S-026', 6, ['FIN-03']]]);
  assert.deepEqual([...viewIds([{ rel: 'docs/requirements/bud/BUD-11.main-flows.md' }])], ['BUD-11']);
  assert.deepEqual(boardErrors({ mapText: MAP, views: [{ rel: 'a/BUD-11.x.md' }], approved: new Set(['S-025']) }), []);
});

test('ПРЛ-15 AC2: row 5 «так» fails closed without a readable screen map', () => {
  const noMap = run({ 'docs/plans/release-x.md': card(), 'docs/ux/screen-map.md': '# Карта\n' });
  assert.equal(noMap.code, 1);
  assert.ok(noMap.out.some((l) => /критерій 27: рядок 5: немає жодного рядка S-NNN .*перевірку не виконано/.test(l)), noMap.out.join('\n'));
  const extraColumn = MAP.replace('| Ролі |', '| Ролі | Нова |').replace('| --- | --- |\n', '| --- | --- | --- |\n').replace(/\| Ow \|/g, '| Ow | x |');
  const wide = run({ 'docs/plans/release-x.md': card(), 'docs/ux/screen-map.md': extraColumn, 'design/canvas/canvas.json': canvas('S-025 Меню «+ Додати» · Пропозиція') });
  assert.ok(wide.out.some((l) => /критерій 27: рядок 5: S-025 без затвердженої дошки/.test(l)), wide.out.join('\n'));
});

test('ПРЛ-15 AC2: a screen listed in tools/screenshots/screens.json with only a «Пропозиція» board is not approved', () => {
  const screens = JSON.stringify({ shots: { 'S-025': 'shot-025' }, proposals: {} });
  const { code, out } = run({ 'docs/plans/release-x.md': card(), 'design/canvas/canvas.json': canvas('S-025 Меню «+ Додати» · Пропозиція'), 'tools/screenshots/screens.json': screens });
  assert.equal(code, 1);
  assert.ok(out.some((l) => /критерій 27: рядок 5: S-025 без затвердженої дошки$/.test(l)), out.join('\n'));
});

test('ПРЛ-15 AC2: every screen of the release is checked, the last row of the map too', () => {
  const map = `${MAP}| S-027 | page | Ще один екран | — | L0 | PoC | BUD-11 | — | Ow |\n`;
  const { code, out } = run({ 'docs/ux/screen-map.md': map, 'docs/plans/release-x.md': card() });
  assert.equal(code, 1);
  const flagged = out.filter((l) => /критерій 27/.test(l)).map((l) => /S-\d+/.exec(l.split('критерій 27')[1])[0]);
  assert.deepEqual(flagged, ['S-025', 'S-027']);
});

// Explicit exclusions: `- Екран поза релізом: S-NNN — причина` in «Перед стартом» (ПРЛ-15, check 27).
const MAP188 = `${MAP}| S-188 | page | Мова і формати | — | L0 | PoC | ACC-05 | — | Ow |\n`;
const withExcl = (...lines) => `${card()}\n${lines.join('\n')}\n`;
const BOARD = { 'design/canvas/canvas.json': canvas('S-025 Меню «+ Додати»') };
const FILES188 = { 'docs/ux/screen-map.md': MAP188, 'docs/requirements/acc/ACC-05.x.md': '# ACC-05@x\n', ...BOARD };
const EXCL = '- Екран поза релізом: S-188 — ACC-05.x.md: розділ поза зрізом';

test('ПРЛ-15 check 27: S-188 shape (ACC-05 has a view, slice excludes the screen) fails without an exclusion', () => {
  const { code, out } = run({ ...FILES188, 'docs/plans/release-x.md': card() });
  assert.equal(code, 1);
  assert.ok(out.some((l) => /S-188 без затвердженої дошки/.test(l)), out.join('\n'));
});

test('ПРЛ-15 check 27: an exclusion line skips exactly that screen', () => {
  const { code, out } = run({ ...FILES188, 'docs/plans/release-x.md': withExcl(EXCL) });
  assert.equal(code, 0, out.join('\n'));
  const other = run({ ...FILES188, 'docs/requirements/bud/BUD-11.x.md': '# BUD-11@x\n', 'design/canvas/canvas.json': canvas('S-025 Меню «+ Додати» · Пропозиція'), 'docs/plans/release-x.md': withExcl(EXCL) });
  assert.ok(other.out.some((l) => /S-025 без затвердженої дошки/.test(l)), 'S-025 is still checked');
  assert.ok(!other.out.some((l) => /S-188/.test(l)));
});

test('ПРЛ-15 check 27: an exclusion with an empty reason is an error naming the plan file and line', () => {
  for (const line of ['- Екран поза релізом: S-188 — ', '- Екран поза релізом: S-188']) {
    const { code, out } = run({ ...FILES188, 'docs/plans/release-x.md': withExcl(line) });
    assert.equal(code, 1);
    assert.ok(out.some((l) => /docs\/plans\/release-x\.md:\d+ критерій 27: виняток .*S-188 без причини/.test(l)), out.join('\n'));
  }
});

test('ПРЛ-15 check 27: an exclusion of a screen missing from the screen map is an error', () => {
  const { code, out } = run({ ...FILES188, 'docs/plans/release-x.md': withExcl(EXCL, '- Екран поза релізом: S-999 — ACC-05.x.md') });
  assert.equal(code, 1);
  assert.ok(out.some((l) => /release-x\.md:\d+ критерій 27: .*S-999 немає в docs\/ux\/screen-map\.md/.test(l)), out.join('\n'));
});

test('ПРЛ-15 check 27: a stale exclusion (screen of another release) is an error', () => {
  const { code, out } = run({ ...FILES188, 'docs/plans/release-x.md': withExcl(EXCL, '- Екран поза релізом: S-026 — FIN-03.x.md') });
  assert.equal(code, 1);
  assert.ok(out.some((l) => /S-026 і так не належить до релізу/.test(l)), out.join('\n'));
});

test('ПРЛ-15 check 27: the same screen listed twice is an error', () => {
  const { code, out } = run({ ...FILES188, 'docs/plans/release-x.md': withExcl(EXCL, EXCL) });
  assert.equal(code, 1);
  assert.ok(out.some((l) => /S-188 указано двічі/.test(l)), out.join('\n'));
});

test('ПРЛ-15 check 27: a malformed exclusion line is an error; lines outside «Перед стартом» are ignored', () => {
  const bad = run({ ...FILES188, 'docs/plans/release-x.md': withExcl('- Екран поза релізом: 188 — x', EXCL) });
  assert.ok(bad.out.some((l) => /не відповідає формі/.test(l)), bad.out.join('\n'));
  const outside = run({ ...FILES188, 'docs/plans/release-x.md': `${card()}\n## Далі\n\n${EXCL}\n` });
  assert.equal(outside.code, 1);
  assert.ok(outside.out.some((l) => /S-188 без затвердженої дошки/.test(l)));
});

test('ПРЛ-15 check 27: exclusions do not weaken the missing screen map error', () => {
  const { code, out } = run({ 'docs/plans/release-x.md': withExcl(EXCL), 'docs/ux/screen-map.md': '# Карта\n' });
  assert.equal(code, 1);
  assert.ok(out.some((l) => /перевірку не виконано/.test(l)), out.join('\n'));
});

test('ПРЛ-15 check 27: exclusionLines reads line numbers and reasons', () => {
  assert.deepEqual(exclusionLines('## Перед стартом\n\n- Екран поза релізом: S-188 — ACC-05.x.md\n## Інше\n- Екран поза релізом: S-1 — x\n'), [{ screen: 'S-188', reason: 'ACC-05.x.md', line: 3 }]);
});
