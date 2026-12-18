// Створено: 2026-12-18
// ПРЛ-5…ПРЛ-9 (docs/plans/release-dev-rules.md): `--release <key>` with checks 1, 4, 5 and 17. Synthetic requirements only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { main } from '../index.mjs';
import { glossaryBanned } from '../lib/release-check.mjs';

const GLOSSARY = (banned = '') => ['# Загальне', '', '## 0.6 Глосарій', '', '| Термін | Визначення | Не вживати |', '| --- | --- | --- |', `| Простір (household) | Набір даних | ${banned} |`, '', '## 0.7 Далі', ''].join('\n');

/** A view of requirement `id` with one FR, AC and EC line each; `link` lines go into «Зв'язки». */
const view = (id, key, { fr = 'Система зберігає запис.', ac = 'Запис збережено.', ec = 'Порожньо.', links = ['- Сценарії: UC-X-1', '- Спільні правила: П-10'], extra = [] } = {}) =>
  [`# ${id}@${key} · Назва`, `> Згенеровано з [${id}.md](${id}.md) командою \`node tools/req-check/index.mjs --views\`. Не редагувати: змінюйте джерело.`, '', `**Реліз:** ${key}`, '', "**Зв'язки**", ...links, '', '**Мета.** Як користувач.', '', '**Функціональні вимоги**', `1. ${fr}`, '', '**Критерії приймання**', `1. **Given** a **When** b **Then** ${ac} (FR 1)`, '', '**Граничні випадки**', `- ${ec} (FR 1)`, '', '**Права доступу.** Бачить Owner.', ...extra, ''].join('\n');

function run(files, key = 'x', { card = true, argv } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prl-'));
  try {
    for (const [rel, text] of Object.entries({ ...(card ? { [`docs/plans/release-${key}.md`]: `# Реліз ${key}\n` } : {}), ...files })) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), text);
    }
    const out = [];
    const code = main(['--root', root, ...(argv ?? ['--release', key])], (l) => out.push(l));
    return { code, out };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
const R = 'docs/requirements/';
/** The catalogue of UC-X-1, the scenario every view names: its «Вимоги:» line covers the steps (check 26, ПРЛ-14). */
const UC_X = ['# Сценарії', '', '## UC-X-1 · Назва', '- **Основний сценарій:**', '  1. Олена додає запис.', '- **Вимоги:** BUD-01, BUD-02, BUD-11, BUD-12, BUD-21, DAT-01.', ''].join('\n');
const gen = (banned) => ({ [`${R}00-general.md`]: GLOSSARY(banned), 'docs/ux/use-cases/UC-X.md': UC_X });

test('ПРЛ-5 AC1: only the views of the release are checked, other releases are not mentioned', () => {
  const { code, out } = run({ ...gen(), [`${R}bud/BUD-01.x.md`]: view('BUD-01', 'x', { fr: 'Це зазвичай так.' }), [`${R}bud/BUD-02.y.md`]: view('BUD-02', 'y', { fr: 'Це зазвичай так.' }) });
  assert.equal(code, 1);
  const text = out.join('\n');
  assert.match(text, /BUD-01\.x\.md/);
  assert.doesNotMatch(text, /BUD-02/);
  assert.doesNotMatch(text, /\.y\.md/);
});

test('ПРЛ-5 AC2: a release without errors exits 0 and prints «0 помилок»', () => {
  const { code, out } = run({ ...gen(), [`${R}bud/BUD-01.x.md`]: view('BUD-01', 'x') });
  assert.equal(code, 0);
  assert.match(out.join('\n'), /0 помилок/);
});

test('ПРЛ-5: an error prints `file:line критерій N: …` and an invalid key throws', () => {
  const { out } = run({ ...gen(), [`${R}bud/BUD-01.x.md`]: view('BUD-01', 'x', { fr: 'Це зазвичай так.' }) });
  assert.equal(out[0], `${R}bud/BUD-01.x.md:13 критерій 4: «зазвичай»`);
  assert.throws(() => run({}, 'Bad Key'), /not a release key/);
});

test('ПРЛ-6 AC1: scenarios and shared rules give a source', () => {
  const { out } = run({ ...gen(), [`${R}bud/BUD-11.x.md`]: view('BUD-11', 'x') });
  assert.doesNotMatch(out.join('\n'), /критерій 1/);
});

test('ПРЛ-6 AC2: no source is an error on the heading line; a «Джерело:» line fixes it', () => {
  const bare = view('BUD-12', 'x', { links: ['- Сценарії: —', '- Спільні правила: —'] });
  const a = run({ ...gen(), [`${R}bud/BUD-12.x.md`]: bare });
  assert.match(a.out[0], /^docs\/requirements\/bud\/BUD-12\.md:1 критерій 1: немає джерела/);
  const b = run({ ...gen(), [`${R}bud/BUD-12.x.md`]: bare, [`${R}bud/BUD-12.md`]: '# BUD-12 · Назва\n\n**Джерело:** журнал рішень.\n\n## Джерело зрізів\n' });
  assert.equal(b.code, 0);
  const c = run({ ...gen(), [`${R}bud/BUD-12.x.md`]: bare, [`${R}bud/BUD-12.md`]: '# BUD-12 · Назва\n\n**Рішення власника (2026-12-11):** так.\n\n## Джерело зрізів\n' });
  assert.equal(c.code, 0);
});

test('ПРЛ-6 AC2: the «Зв\'язки» item forms of TEMPLATE.md («- Джерело: …», «- Рішення власника …») are a source', () => {
  for (const line of ['- Джерело: рішення власника (2026-12-03, журнал рішень)', '- Рішення власника (2026-12-10; журнал): так.']) {
    const { code, out } = run({ ...gen(), [`${R}bud/BUD-12.x.md`]: view('BUD-12', 'x', { links: ['- Сценарії: —', '- Спільні правила: —', line] }) });
    assert.equal(code, 0, `${line}: ${out.join('\n')}`);
  }
});

test('ПРЛ-7 AC1: «зазвичай» in an FR is an error with its line', () => {
  const { code, out } = run({ ...gen(), [`${R}dat/DAT-01.x.md`]: view('DAT-01', 'x', { fr: 'За курсом до цієї дати, зазвичай попереднього робочого дня.' }) });
  assert.equal(code, 1);
  assert.match(out[0], /DAT-01\.x\.md:13 критерій 4: «зазвичай»/);
});

test('ПРЛ-7 AC2: «швидкого» is not «швидко»', () => {
  const { code } = run({ ...gen(), [`${R}bud/BUD-11.x.md`]: view('BUD-11', 'x', { fr: 'Окремої форми швидкого додавання немає.' }) });
  assert.equal(code, 0);
});

test('ПРЛ-7 AC3: a UC title and a quoted or code span are data, not an FR line', () => {
  const links = ['- Сценарії: UC-X-1', '- Спільні правила: П-10'];
  const ok = run({ ...gen(), [`${R}bud/BUD-11.x.md`]: view('BUD-11', 'x', { links, extra: ['', '**Сценарії.** Швидко додати витрату вручну, тощо.'], fr: 'Кнопка «Швидко додати» і `тощо` є даними.' }) });
  assert.equal(ok.code, 0);
});

test('ПРЛ-7: every listed vague word is blocked in FR, AC and EC', () => {
  for (const w of ['тощо', 'і т. д.', 'за потреби', 'якщо можливо', 'Зазвичай', 'швидко', 'зручно', 'інтуїтивно', 'достатньо']) {
    for (const where of ['fr', 'ac', 'ec']) {
      const { code, out } = run({ ...gen(), [`${R}bud/BUD-11.x.md`]: view('BUD-11', 'x', { [where]: `Текст ${w} далі.` }) });
      assert.equal(code, 1, `${w} in ${where}`);
      assert.match(out[0], /критерій 4/);
    }
  }
});

test('ПРЛ-7: an error in a generated view points at the line of the source', () => {
  const src = ['# BUD-11 · Назва', '', '## Джерело зрізів', '', '1. [лише poc] Система зберігає запис, зазвичай одразу.'].join('\n');
  const { out } = run({ ...gen(), [`${R}bud/BUD-11.md`]: src, [`${R}bud/BUD-11.poc.md`]: view('BUD-11', 'poc', { fr: 'Система зберігає запис, зазвичай одразу.' }) }, 'poc');
  assert.match(out[0], /^docs\/requirements\/bud\/BUD-11\.md:5 критерій 4: «зазвичай»/);
});

test('ПРЛ-8 AC1: a banned word of the glossary names the term to use', () => {
  const { code, out } = run({ ...gen('домогосподарство'), [`${R}bud/BUD-11.x.md`]: view('BUD-11', 'x', { ac: 'домогосподарство бачить запис.' }) });
  assert.equal(code, 1);
  assert.match(out[0], /критерій 5: «домогосподарство» → «простір»/);
});

test('ПРЛ-8 AC2: an empty «Не вживати» column gives no criterion 5 errors', () => {
  const { code } = run({ ...gen(''), [`${R}bud/BUD-11.x.md`]: view('BUD-11', 'x', { ac: 'домогосподарство бачить запис.' }) });
  assert.equal(code, 0);
  assert.deepEqual(glossaryBanned(GLOSSARY('')), []);
  assert.throws(() => glossaryBanned('## 0.6 Глосарій\n\n| Термін | Визначення |\n| --- | --- |\n| А | б |\n'), /Не вживати/);
});

test('ПРЛ-9 AC1: «TBD» in quotes or code is data', () => {
  const { code } = run({ ...gen(), [`${R}bud/BUD-21.x.md`]: view('BUD-21', 'x', { fr: 'Файл користувача має позначку «TBD» і `TBD`.' }) });
  assert.equal(code, 0);
});

test('ПРЛ-9 AC2: «TBD» and «уточнити» are errors; a number with a unit fixes it', () => {
  const bad = run({ ...gen(), [`${R}bud/BUD-21.x.md`]: view('BUD-21', 'x', { fr: 'Ліміт — TBD.', ec: 'Треба уточнити.' }) });
  assert.equal(bad.code, 1);
  assert.match(bad.out.join('\n'), /критерій 17: «TBD»/);
  assert.match(bad.out.join('\n'), /критерій 17: «уточнити»/);
  const good = run({ ...gen(), [`${R}bud/BUD-21.x.md`]: view('BUD-21', 'x', { fr: 'Ліміт — 20 МБ.', ec: 'Уточненого значення немає.' }) });
  assert.equal(good.code, 0);
});

test('ПРЛ-9: «TBD» and «уточнити» are blocked in the whole requirement text, not only in FR, AC, EC', () => {
  const bad = run({ ...gen(), [`${R}bud/BUD-21.x.md`]: view('BUD-21', 'x', { extra: ['', '**Примітки.** Ліміт TBD, треба уточнити.'] }) });
  assert.equal(bad.code, 1);
  assert.match(bad.out.join('\n'), /BUD-21\.x\.md:\d+ критерій 17: «TBD»/);
  assert.match(bad.out.join('\n'), /критерій 17: «уточнити»/);
  const ok = run({ ...gen(), [`${R}bud/BUD-21.x.md`]: view('BUD-21', 'x', { extra: ['', '```', 'TBD', '```', 'Позначка «TBD» і `уточнити`.'] }) });
  assert.equal(ok.code, 0);
});

test('ПРЛ-5: --release-ready row 3 «так» fails while --release finds errors', () => {
  const card = ['# Реліз x', '', '## Перед стартом', '', '| № | Пункт | Стан | Доказ |', '|---|---|---|---|', '| 1 | a | ні | |', '| 2 | b | ні | |', '| 3 | c | так | #1 |', '| 4 | d | ні | |', '| 5 | e | ні | |', '| 6 | f | не стосується — x | |', ''].join('\n');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prl-'));
  try {
    for (const [rel, text] of Object.entries({ 'docs/plans/release-x.md': card, ...gen(), [`${R}bud/BUD-01.x.md`]: view('BUD-01', 'x', { fr: 'Це зазвичай так.' }) })) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), text);
    }
    const out = [];
    main(['--root', root, '--release-ready', 'all'], (l) => out.push(l));
    assert.match(out.join('\n'), /row 3 says «так», but `--release x` finds 1 errors/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Security review #1961: the gate fails closed on an unknown key, an empty release, a missing glossary and a source
// link that leaves docs/requirements; row 3 «не стосується» cannot hide a release that has views.
test('ПРЛ-5: an unknown release key fails instead of «0 помилок»', () => {
  assert.throws(() => run({ ...gen(), [`${R}bud/BUD-01.x.md`]: view('BUD-01', 'x') }, 'nosuch', { card: false }), /is not in .*releases\.md/);
});

test('ПРЛ-5: a release with no views exits 1', () => {
  const { code, out } = run({ ...gen() });
  assert.equal(code, 1);
  assert.match(out.join('\n'), /немає жодного зрізу \*\.x\.md/);
});

test('ПРЛ-8: a missing 00-general.md or a glossary without «Не вживати» fails', () => {
  assert.throws(() => run({ [`${R}bud/BUD-01.x.md`]: view('BUD-01', 'x') }), /00-general\.md not found/);
  const renamed = GLOSSARY('домогосподарство').replace('Не вживати', 'Не вживайте');
  assert.throws(() => run({ [`${R}00-general.md`]: renamed, [`${R}bud/BUD-01.x.md`]: view('BUD-01', 'x') }), /Не вживати/);
  assert.throws(() => glossaryBanned('# Загальне\n'), /0\.6/);
});

test('ПРЛ-6: a source link outside docs/requirements is not read, so check 1 still fails', () => {
  const bare = view('BUD-12', 'x', { links: ['- Сценарії: —', '- Спільні правила: —'] }).replace(/\[BUD-12\.md\]\(BUD-12\.md\)/, '[../../../outside.md](../../../outside.md)');
  const { code, out } = run({ ...gen(), 'outside.md': '# x\n\n**Джерело:** будь-що.\n\n## Джерело зрізів\n', [`${R}bud/BUD-12.x.md`]: bare });
  assert.equal(code, 1);
  assert.match(out.join('\n'), /критерій 1: немає джерела/);
});

test('ПРЛ-5: --release-ready row 3 «не стосується» fails while the release has views', () => {
  const card = ['# Реліз x', '', '## Перед стартом', '', '| № | Пункт | Стан | Доказ |', '|---|---|---|---|', '| 1 | a | ні | |', '| 2 | b | ні | |', '| 3 | c | не стосується — немає | |', '| 4 | d | ні | |', '| 5 | e | ні | |', '| 6 | f | не стосується — x | |', ''].join('\n');
  const { code, out } = run({ 'docs/plans/release-x.md': card, ...gen(), [`${R}bud/BUD-01.x.md`]: view('BUD-01', 'x', { fr: 'Це зазвичай так.' }) }, 'x', { card: false, argv: ['--release-ready', 'x'] });
  assert.equal(code, 1);
  assert.match(out.join('\n'), /row 3 says «не стосується», but the release has 1 \*\.x\.md views/);
});

test('ПРЛ-8: a section «0.6 Глосарій» without a table fails, so check 5 never passes silently', () => {
  assert.throws(() => glossaryBanned('## 0.6 Глосарій\n\nТаблицю перенесено.\n\n## 0.7 Далі\n'), /no glossary table/);
});
