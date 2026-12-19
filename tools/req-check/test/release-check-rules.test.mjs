// Створено: 2026-12-18
// ПРЛ-10…ПРЛ-12 (docs/plans/release-dev-rules.md): `--release <key>` with checks 6, 9 and 13. Synthetic requirements only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { main } from '../index.mjs';
import { numbersWithoutUnit, rightsText, UNITS } from '../lib/release-check-rules.mjs';

const GENERAL = ['# Загальне', '', '## 0.6 Глосарій', '', '| Термін | Визначення | Не вживати |', '| --- | --- | --- |', '| Простір (household) | Набір даних |  |', '', '## 0.7 Далі', ''].join('\n');
const RIGHTS = '**Права доступу.** Бачить і змінює Owner.';

/** A view of requirement `id` with one FR, AC (`ac` is the whole AC text) and EC; `rights` null drops the section. */
const view = (id, key, { fr = 'Система зберігає запис.', ac = '**Given** a **When** b **Then** запис збережено.', ec = 'Порожньо.', rights = RIGHTS } = {}) =>
  [`# ${id}@${key} · Назва`, `> Згенеровано з [${id}.md](${id}.md) командою \`node tools/req-check/index.mjs --views\`. Не редагувати: змінюйте джерело.`, '', `**Реліз:** ${key}`, '', "**Зв'язки**", '- Спільні правила: П-10', '', '**Мета.** Як користувач.', '', '**Функціональні вимоги**', `1. ${fr}`, '', '**Критерії приймання**', `1. ${ac} (FR 1)`, '', '**Граничні випадки**', `- ${ec} (FR 1)`, '', ...(rights === null ? [] : [rights, '']), ''].join('\n');

function run(files, key = 'x') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prl-rules-'));
  try {
    for (const [rel, text] of Object.entries({ [`docs/plans/release-${key}.md`]: `# Реліз ${key}\n`, 'docs/requirements/00-general.md': GENERAL, ...files })) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), text);
    }
    const out = [];
    const code = main(['--root', root, '--release', key], (l) => out.push(l));
    return { code, text: out.join('\n') };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
const one = (opts, id = 'BUD-01') => run({ [`docs/requirements/bud/${id}.x.md`]: view(id, 'x', opts) });

test('ПРЛ-10 AC1: «понад 3 с» has a unit', () => {
  const { code, text } = one({ ac: '**Given** завантаження триває понад 3 с **When** минуло 3 с **Then** показано підказку.' });
  assert.equal(code, 0, text);
});

test('ПРЛ-10 AC2: «понад 3» without a unit is «критерій 6: число без одиниці»', () => {
  const { code, text } = one({ ac: '**Given** завантаження триває понад 3 **When** минуло 3 с **Then** показано підказку.' });
  assert.equal(code, 1);
  assert.match(text, /BUD-01\.x\.md:15 критерій 6: число без одиниці: «понад 3»/);
});

test('ПРЛ-10 AC3: «40 рядків» and bare counters pass; «до N», «більше N» block; ≤, < and «…», `…` are data', () => {
  { const r0 = one({ ac: '**Given** у файлі 40 рядків категорії «Авто»: у 25 підкатегорія «Пальне», у 6 — «—» **When** a **Then** б.' }); assert.equal(r0.code, 0, r0.text); }
  for (const [bad, phrase] of [['до 5', 'до 5'], ['більше 10', 'більше 10']]) {
    const r = one({ fr: `Список має ${bad} рядків-заголовків без одиниці: ${bad}.` });
    assert.equal(r.code, 1);
    assert.match(r.text, new RegExp(`«${phrase}»`));
  }
  { const r1 = one({ fr: 'Довжина < 5, а ліміт ≤ 7; не більше «до 5» і `більше 10`.' }); assert.equal(r1.code, 0, r1.text); }
  { const r2 = one({ fr: 'Ліміт до 20 символів, більше 5 разів, до 3 хв, понад 10%, до 100 €, до 2026-09.' }); assert.equal(r2.code, 0, r2.text); }
});

test('ПРЛ-10: the unit list is checked by units and bounds', () => {
  for (const u of ['€', 'грн', '%', 'с', 'хв', 'px', 'МБ']) assert.ok(UNITS.includes(u), u);
  assert.deepEqual(numbersWithoutUnit('понад 3 с'), []);
  assert.deepEqual(numbersWithoutUnit('до 0,5'), ['до 0,5']);
  assert.deepEqual(numbersWithoutUnit('менше 28–36'), ['менше 28–36']);
  assert.deepEqual(numbersWithoutUnit('до 28–36 px'), []);
  assert.deepEqual(numbersWithoutUnit('Усі до 5-го'), []);
});

test('ПРЛ-11 AC1: «коректно» after Then is «критерій 9: «коректно» в Then»', () => {
  const { code, text } = one({ ac: '**Given** ліміт 60 запитів **When** надходить 61-й **Then** API повертає 429; 60 попередніх запитів оброблено коректно.' });
  assert.equal(code, 1);
  assert.match(text, /критерій 9: «коректно» в Then/);
});

test('ПРЛ-11 AC2: «правильного» is not «правильно»; words before Then and in «…» pass; the other words block', () => {
  assert.equal(one({ ac: '**Given** a **When** b **Then** після правильного коду відкривається екран.' }).code, 0);
  assert.equal(one({ ac: '**Given** все працює коректно **When** b **Then** показано «зрозуміло».' }).code, 0);
  for (const w of ['правильно', 'зрозуміло', 'належним чином', 'Коректно']) {
    const r = one({ ac: `**Given** a **When** b **Then** запис ${w} показано.` });
    assert.equal(r.code, 1, w);
    assert.match(r.text, /критерій 9/);
  }
});

test('ПРЛ-12 AC1: a requirement with «Права доступу» passes', () => {
  const { code, text } = one({});
  assert.equal(code, 0, text);
  assert.equal(one({ rights: '**Права доступу**\n\nOwner бачить усе; Viewer лише читає.' }).code, 0);
});

test('ПРЛ-12 AC2: no section is «критерій 13: немає «Права доступу»»; «не стосується — причина» removes it', () => {
  const r = one({ rights: null }, 'CMP-22');
  assert.equal(r.code, 1);
  assert.match(r.text, /CMP-22\.md:1 критерій 13: немає «Права доступу»/);
  assert.equal(one({ rights: '**Права доступу.** не стосується — компонент без даних користувача', }, 'CMP-22').code, 0);
  assert.equal(one({ rights: '**Права доступу**\n\n**Інше**' }).code, 1);
  assert.match(one({ rights: '**Права доступу.** не стосується' }).text, /без причини/);
  assert.equal(rightsText(['текст']), null);
});
test('ПРЛ-10: a contrast ratio «4,5 : 1» has its unit; «до 5 систем» and a bound inside a word are checked by whole words', () => {
  assert.deepEqual(numbersWithoutUnit('контраст не менше 4,5 : 1, рамки — не менше 3:1'), []);
  assert.deepEqual(numbersWithoutUnit('понад 3 рамки, контраст 4:1'), ['понад 3']);
  assert.deepEqual(numbersWithoutUnit('до 5 систем'), ['до 5']);
  assert.deepEqual(numbersWithoutUnit('кредо 5, понад 2 роки'), []);
});

test('ПРЛ-10: the error points to the source line, not the view line', () => {
  const src = ['# BUD-01 · Назва', '', '## Джерело зрізів', '', '**Критерії приймання**', '#. [poc] **Given** триває понад 3 **When** b **Then** c. (FR 1)', ''].join('\n');
  const r = run({ 'docs/requirements/bud/BUD-01.md': src, 'docs/requirements/bud/BUD-01.poc.md': view('BUD-01', 'poc', { ac: '**Given** триває понад 3 **When** b **Then** c.' }) }, 'poc');
  assert.equal(r.code, 1);
  assert.match(r.text, /^docs\/requirements\/bud\/BUD-01\.md:6 критерій 6: число без одиниці: «понад 3»$/m);
});

test('ПРЛ-11: an AC over two lines is read from Then on, across the line break; FR and EC are not checked', () => {
  const multi = (ac) => run({ 'docs/requirements/bud/BUD-01.x.md': view('BUD-01', 'x', { ac }).replace(' (FR 1)\n', '\n   (FR 1)\n') });
  const after = multi('**Given** a **When** b **Then** запис\n   показано коректно.');
  assert.equal(after.code, 1, after.text);
  assert.match(after.text, /критерій 9: «коректно» в Then/);
  assert.equal(multi('**Given** a\n   **When** все коректно **Then** c.').code, 0);
  assert.equal(one({ ec: '**Given** x **When** y **Then** показано коректно.' }).code, 0);
});

test('ПРЛ-12: components and design-system files in cmp/ and ds/ need the section; a bold mention inside a line is not the section', () => {
  for (const dir of ['cmp', 'ds']) {
    const id = dir === 'cmp' ? 'CMP-22' : 'DS-24';
    const r = run({ [`docs/requirements/${dir}/${id}.x.md`]: view(id, 'x', { rights: null }) });
    assert.equal(r.code, 1, dir);
    assert.match(r.text, new RegExp(`${id}\\.md:1 критерій 13: немає «Права доступу»`));
  }
  assert.equal(one({ rights: null, fr: 'Система зберігає запис; **Права доступу** задає BUD-02.' }).code, 1);
  assert.equal(one({ rights: '**Права доступу.** Бачить Owner; для Viewer не стосується' }).code, 0);
  for (const bad of ['не стосується —', 'Не стосується:', 'не стосується – .']) assert.match(one({ rights: `**Права доступу.** ${bad}` }).text, /без причини/, bad);
});
