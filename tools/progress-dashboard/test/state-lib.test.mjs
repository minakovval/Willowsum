// PRC-02 (owner, 2026-12-06, docs/decisions/log/2026-12-06-owner-dashboard-redesign.md): the state.json rules of the
// redesigned owner dashboard, on synthetic fixtures.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import * as L from '../state-lib.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const REGISTER = [
  '| Q | Тип | Реліз | Вимоги | Питання | Варіанти (рекомендація) | Потрібна до | Статус |',
  '| --- | --- | --- | --- | --- | --- | --- | --- |',
  '| Q-900 | Р | accounts | FIN-12 | Що робити з датою в **минулому**: а) перерахувати графік; б) лише майбутні; в) заборонити. Рекомендація: **а**. Плюс: збігається з банком. Мінус: складніше. Пом\'якшення: сторно. (Раніше: реліз «MVP».) | у тексті питання; рекомендація там само | старту accounts (раніше «Коли поставити»: план) | відкрите |',
  '| Q-901 | У | budget | BUD-06 | Як рахувати «Власний»? FR 1 вимагає. а) за діапазонами (раджу) Ризики: мало даних. Як пом\'якшити: підпис. б) за днем. Мінуси: сезонність. | у тексті питання; рекомендація там само | старту budget | відкрите |',
  '| Q-902 | Р | analytics | ANL-01 | Сторонній сервіс чи власний збір? | а) сторонній сервіс; б) власний збір (рек.) | підготовки релізу analytics | відкрите |',
  '| Q-903 | Р | cloud | ARC-01 | **Сім рішень на перегляд.** Варіанти — у рев\'ю. | у тексті питання | старту cloud | відкрите |',
  '| Q-904 | Р | cloud | ARC-01 | Закрите? а) так; б) ні. | — | — | закрите 2026-12-01 |',
].join('\n');

describe('owner-question register → question cards', () => {
  const qs = L.parseRegister(REGISTER);
  it('takes only open questions, with type, release, refs and «потрібна до» without the old column', () => {
    assert.deepEqual(qs.map((q) => q.id), ['Q-900', 'Q-901', 'Q-902', 'Q-903']);
    assert.equal(qs[0].needBy, 'старту accounts');
    assert.equal(qs[0].blocking, true);
    assert.equal(qs[1].blocking, false, 'type У is a clarifying question');
  });
  it('splits options in the question text, the recommendation and its plus, minus and mitigation', () => {
    const q = qs[0];
    assert.equal(q.title, 'Що робити з датою в минулому');
    assert.deepEqual(q.options.map((o) => [o.k, o.text]), [['а', 'перерахувати графік'], ['б', 'лише майбутні'], ['в', 'заборонити']]);
    assert.equal(q.rec, 'а');
    assert.deepEqual(q.options[0].pros, ['збігається з банком']);
    assert.deepEqual(q.options[0].cons, ['складніше']);
    assert.equal(q.options[0].mitigation, 'сторно');
  });
  it('reads «(раджу)» and per-option risks; the text after the question mark is context', () => {
    const q = qs[1];
    assert.equal(q.title, 'Як рахувати «Власний»?');
    assert.equal(q.context, 'FR 1 вимагає.');
    assert.equal(q.rec, 'а');
    assert.deepEqual(q.options[0].cons, []);
    assert.deepEqual(q.options[0].risks, ['мало даних'], '«Ризики» are kept apart from «Мінуси»');
    assert.equal(q.options[0].mitigation, 'підпис');
    assert.deepEqual(q.options[1].cons, ['сезонність']);
  });
  it('reads options from the «Варіанти» column, «(рек.)» marking the recommendation', () => {
    assert.deepEqual(qs[2].options.map((o) => o.text), ['сторонній сервіс', 'власний збір']);
    assert.equal(qs[2].rec, 'б');
  });
  it('reads per-option risks and the rationale «Чому:» after the recommendation', () => {
    const [q] = L.parseRegister(`| Q-907 | Р | cloud | x | Де зберігати копії? Контекст. | а) у хмарі. Плюси: просто. Мінуси: платно. Ризики: збій постачальника. Пом'якшення: друга копія; б) локально. Плюси: дешево. Мінуси: ручна праця. Ризики: втрата диска. Пом'якшення: нагадування. Рекомендація ведучого: **а**. Чому: копії не залежать від комп'ютера користувача. | старту cloud | відкрите |`);
    assert.equal(q.rec, 'а');
    assert.equal(q.recWhy, "копії не залежать від комп'ютера користувача.");
    assert.deepEqual(q.options.map((o) => [o.pros, o.cons, o.risks, o.mitigation]), [
      [['просто'], ['платно'], ['збій постачальника'], 'друга копія'],
      [['дешево'], ['ручна праця'], ['втрата диска'], 'нагадування'],
    ]);
    assert.equal(q.options[1].text, 'локально', 'the recommendation and its rationale do not leak into the last option');
  });
  it('without «Чому:» the rationale is null', () => {
    assert.equal(qs[0].recWhy, null);
    assert.equal(qs[3].recWhy, null);
  });
  it('a question without options is answered in free text', () => {
    assert.deepEqual(qs[3].options, []);
    assert.equal(qs[3].rec, null);
  });
  it('reads «Рекомендація ведучого: б)» of the real register (Q-056), without it leaking into the option text', () => {
    const [q] = L.parseRegister(`| Q-906 | У | accounts | x | Чи робити б)? а) так; б) ні, лишити теги. Рекомендація ведучого: б) — теги вже зберігають мітку. | у тексті питання | старту | відкрите |`);
    assert.equal(q.rec, 'б');
    assert.equal(q.recBy, 'ведучого');
    assert.equal(q.options[1].text, 'ні, лишити теги');
  });
  it('parses every open question of the real register', () => {
    const real = L.parseRegister(read('docs/plans/owner-questions-later.md'));
    for (const q of real) {
      assert.ok(q.title, q.id);
      if (q.rec) assert.ok(q.options.some((o) => o.k === q.rec), `${q.id}: recommendation ${q.rec} is one of the options`);
      for (const o of q.options) assert.doesNotMatch(o.text, /Рекомендаці/u, `${q.id}: option ${o.k} swallowed the recommendation`);
    }
  });
});

const RELEASES = [
  { n: 1, key: 'poc', name: 'PoC' },
  { n: 2, key: 'accounts', name: 'Рахунки і графіки' },
  { n: 3, key: 'import', name: 'Імпорт і чеки' },
];

describe('wave plans → rows with a release and a phase', () => {
  const m = L.releaseMatcher(RELEASES);
  const row = (n, title, note = '') => `| ${n} | ${title} | ${note} | a | b | c | 3 | d | e |`;
  const wave = ['# Хвиля 9', '', '**Мета хвилі:** закрити реліз «Рахунки і графіки».', '', '## План',
    'Питання власнику — рядки 3, 5–6 чекають B0.', '### A. Закриття релізу', row(1, 'Прохід сценаріїв приймання'),
    '### B. Імпорт: розбір файлів', row('B0', 'Зачистка вимог import'), row(3, 'Розбір CSV'), row(4, 'Розбір XLSX', 'Q-777'),
    row(5, 'Рецепти'), row(6, 'Майстер')].join('\n');
  const rows = L.parseWave(wave, 'wave-9.md', m);
  it('assigns the release from the row, then the part heading, then the wave goal', () => {
    assert.deepEqual(rows.map((r) => `${r.row}:${r.rel}`), ['1:accounts', 'B0:import', '3:import', '4:import', '5:import', '6:import']);
  });
  it('assigns the phase: preparation, development, acceptance', () => {
    assert.deepEqual(rows.map((r) => r.phase), ['accept', 'prep', 'dev', 'dev', 'dev', 'dev']);
  });
  it('marks rows the plan says wait for the owner', () => {
    assert.deepEqual(rows.filter((r) => r.waitsOwner).map((r) => r.row), ['B0', '3', '5', '6']);
    assert.deepEqual(L.qIdsIn(rows[3].note), ['Q-777']);
  });
  it('2026-12-12: once the plan records the owner’s answers, the rows wait for B0 (agents), not for the owner', () => {
    const answered = L.parseWave(wave.replace('Питання власнику — рядки', 'Питання власнику — п. 2 і 3 (відповіді 2026-12-05 нижче); рядки'), 'wave-9.md', m);
    assert.deepEqual(answered.filter((r) => r.waitsOwner).map((r) => r.row), []);
  });
  it('2026-12-12: rows that wait for a point with no dated answer still wait for the owner', () => {
    const waits = (line) => L.parseWave(wave.replace('Питання власнику — рядки 3, 5–6 чекають B0.', line), 'wave-9.md', m).filter((r) => r.waitsOwner).map((r) => r.row);
    assert.deepEqual(waits('Питання власнику — п. 2 і 4 (відповідь 2026-12-05 у п. 2); рядки 3, 5–6 чекають п. 4.'), ['3', '5', '6']);
    assert.deepEqual(waits('Питання власнику — п. 2 і 4 (відповідь 2026-12-05 у п. 2); рядки 3, 5–6 чекають п. 2.'), []);
    assert.deepEqual(waits('Питання власнику — п. 2 і 4 (відповідь 2026-12-05 у п. 2); рядки 3, 5–6 чекають B0.'), ['B0', '3', '5', '6'], 'no point named: they wait for all asked');
    assert.deepEqual(waits('Питання власнику — п. 2 і 3 (відповіді 2026-12-05 нижче, у п. 2 і 3); рядки 3, 5–6 чекають B0, тобто п. 2 і 3.'), [], 'the wave-6 wording');
  });
});

describe('wave plans with named columns (waves 7 and 8)', () => {
  const m = L.releaseMatcher(RELEASES);
  const wave = ['# Хвиля 10: план PR (реліз import)', '', '## Порядок PR', '### A. Основа',
    '| # | Рядок | Статус | P10/P50/P90 | SP | Моделі | Ч |', '| ---: | --- | --- | --- | ---: | --- | :---: |',
    '| 1 | Z1: Копія прототипів | злито #1350 | 1 (карт.) | 1 | — | — |',
    '| 2 | R2: Шаблони | частково: #1451 злито; решта не почато | 2 · 3 · 5 | 3 (карт.) | — | — |',
    '| 3 | R3: Меню | не почато | не оцінено | не оцінено | — | — |',
    '### B. Сервер',
    '| # | PR | Що входить | Статус | Клас | P10/P50/P90 рядків | SP (P10 · P50 · P90) | Моделі | Ч | Залежить від |',
    '| ---: | --- | --- | --- | --- | --- | --- | --- | :---: | --- |',
    '| 4 | Розбір CSV | IMP-01, Q-777 | не почато | standard | 600/900/1500 | 3 · 5 · 8 | S | — | 1 |',
    '| 5 | Розбір XLSX | IMP-02 | не почато | standard | — | 2–3 | S | — | 4 |',
    '', '## Звіт', '| # | PR | SP | Що лишилось і куди |', '| --- | --- | --- | --- |', '| 6 | #1 | 5 | — |'].join('\n');
  const rows = L.parseWave(wave, 'wave-10.md', m);
  it('reads every row table by its header and skips tables that are not plan rows', () => {
    assert.deepEqual(rows.map((r) => r.row), ['1', '2', '3', '4', '5']);
  });
  it('reads SP as a number, P50 of «P10 · P50 · P90», the midpoint of a range, 0 when not estimated', () => {
    assert.deepEqual(rows.map((r) => r.sp), [1, 3, 0, 5, 2.5]);
  });
  it('a row whose status starts with «злито» is done; a partly merged row stays open', () => {
    assert.deepEqual(rows.map((r) => r.done), [true, false, false, false, false]);
  });
  it('the note holds the scope, status and dependencies, so question IDs are found', () => {
    assert.deepEqual(L.qIdsIn(rows[3].note), ['Q-777']);
  });
  it('every row belongs to the release named in the wave title, even when its text names another', () => {
    assert.deepEqual(rows.map((r) => r.rel), ['import', 'import', 'import', 'import', 'import']);
    const other = L.parseWave(wave.replace('| 1 | Z1: Копія прототипів', '| 1 | Z1: Копія прототипів accounts'), 'wave-10.md', m);
    assert.equal(other[0].rel, 'import');
  });
});

describe('wave SP cell', () => {
  it('reads the plain, annotated, three-point and range forms', () => {
    assert.deepEqual(['5', '5 (заднім числом)', '3 · 5 · 8 (сліпа 2026-12-10)', '2–3 (карт.)', 'не оцінено', '', '1,5'].map(L.waveSp), [5, 5, 5, 2.5, 0, 0, 1.5]);
  });
});

describe('release status', () => {
  const rows = { poc: [{ phase: 'dev', closed: true }, { phase: 'dev', closed: false }], accounts: [{ phase: 'dev', closed: true }, { phase: 'dev', closed: false }], import: [{ phase: 'prep', closed: false }] };
  const st = (tags, r = rows, card = () => false) => L.releaseStatus(RELEASES, new Set(tags), (k) => r[k] ?? [], card);
  it('the earliest untagged release is closing once a later one is under way or its dev rows are closed; tagged is done', () => {
    assert.deepEqual(st([]), ['closing', 'active', 'preparing']);
    assert.deepEqual(st(['release-poc']), ['done', 'active', 'preparing']);
    assert.deepEqual(st(['release-poc'], { ...rows, accounts: [{ phase: 'dev', closed: true }] }), ['done', 'closing', 'preparing']);
  });
  it('without later work the earliest release stays active; nothing else is planned work', () => {
    assert.deepEqual(st([], { poc: rows.poc }), ['active', 'planned', 'planned']);
    assert.deepEqual(st([], { poc: rows.poc }, (k) => k === 'import'), ['active', 'planned', 'preparing']);
  });
});

describe('session ledger of #180 → cost by day', () => {
  const body = ['## Сесії', '| Сесія | Час | Токени | Агенти | Ведучий | x | $ | a | b | c | Примітка |', '| --- |',
    '| s1 | 2026-11-10 22:00 → 2026-11-11 02:00 | 1,5 млрд | 300 млн | 100 млн | x | 400 | a | b | c | [довга](u) сесія |',
    '| s2 | 2026-11-11 10:00–12:00 | 200 млн | — | — | x | — | a | b | c | |', '## PR'].join('\n');
  const s = L.parseSessions(body);
  it('reads times, tokens in millions, the price and the lead share', () => {
    assert.equal(s.length, 2);
    assert.equal(s[0].tok, 1500);
    assert.equal(s[0].usd, 400);
    assert.equal(s[0].leadShare, 0.25);
    assert.equal(s[0].note, 'довга сесія');
    assert.equal(s[1].usd, null);
  });
  it('spreads a session over its hours by UTC day and marks days with an unpriced session', () => {
    const d = L.spreadDays(s, new Date('2026-11-11T23:00:00Z'));
    assert.deepEqual([...d.keys()], ['2026-11-10', '2026-11-11']);
    assert.equal(d.get('2026-11-10').usd, 200);
    assert.equal(d.get('2026-11-11').usd, 200);
    assert.equal(d.get('2026-11-11').gap, true);
  });
});

describe('actual SP from the squash commits on main', () => {
  const kind = (p) => (p.endsWith('.gen.ts') ? 'generated' : 'src');
  const log = ['@Feature (#10)', '150\t50\tsrc/a.ts', '900\t0\tsrc/b.gen.ts', '-\t-\timg.png', '@Docs {x => y} (#11)', '10\t0\tdocs/{old => new}/a.md', '@No PR number', '5\t5\tx'].join('\n');
  it('sums added and deleted lines per PR, without generated and binary files', () => {
    assert.deepEqual([...L.linesByPr(log, kind)], [[10, 200], [11, 10]]);
  });
  it('turns lines into SP by the sp.md formula', () => {
    assert.deepEqual([0, 50, 100, 200, 600, 1500].map(L.spOfLines), [0, 1, 1, 2, 3, 8]);
  });
  it('sorts a PR into defects, processes or development', () => {
    const bugs = new Set([7]);
    assert.equal(L.categoryOf({ title: 'BUD-01: x', body: 'Closes #7' }, bugs), 'fix');
    assert.equal(L.categoryOf({ title: 'flaky e2e', body: '' }, bugs), 'fix');
    assert.equal(L.categoryOf({ title: 'PRC-02: x', body: '' }, bugs), 'proc');
    assert.equal(L.categoryOf({ title: 'X', body: 'Вид роботи: накладні' }, bugs), 'proc');
    // Owner decision 2026-12-07: the line wins over the guess from the title and the closed bugs.
    assert.equal(L.categoryOf({ title: 'flaky e2e', body: 'Вид роботи: робота' }, bugs), 'dev');
    assert.equal(L.categoryOf({ title: 'PRC-02: x', body: 'Closes #7\nВид роботи: дефект' }, bugs), 'fix');
    assert.equal(L.categoryOf({ title: 'BUD-01: x', body: 'Closes #7\nВид роботи: накладні' }, bugs), 'proc');
    assert.equal(L.categoryOf({ title: 'CICD-01: x', body: 'Вид роботи: зміна обсягу' }, bugs), 'req', 'a scope change is «Вимоги» (owner, 2026-12-15)');
    assert.equal(L.categoryOf({ title: 'CICD-01: x', body: 'Вид роботи: інше' }, bugs), 'proc');
    // Only a valid line counts as explicit: another value, a doubled line or a line in a comment does not.
    const bodies = ['Вид роботи: дефект', 'Вид роботи: інше', 'Вид роботи: робота\nВид роботи: робота', '<!-- Вид роботи: робота -->', '- **Вид роботи:** накладні', null];
    assert.deepEqual(L.kindExplicit(bodies.map((body) => ({ body }))), { n: 2, of: 6 });
    assert.equal(L.categoryOf({ title: 'FIN-01: x', body: 'Рядок плану: wave-5.md №14' }, bugs), 'dev');
    assert.equal(L.planRowOf('Рядок плану: wave-5.md №14'), 'wave-5.md 14');
  });
});

describe('where the money went, and why a day jumps', () => {
  const day = (usd) => ({ usd, tok: 0, gap: false, gaps: 0, lead: usd * 0.2, unk: 0, notes: new Set(['s: примітка']) });
  const days = new Map([['2026-11-01', day(100)], ['2026-11-02', day(100)], ['2026-11-03', day(100)], ['2026-11-04', day(400)], ['2026-11-05', day(100)]]);
  const merged = [{ number: 1, merged_at: '2026-11-04T10:00:00Z', cat: 'fix', spFact: 3 }, { number: 2, merged_at: '2026-11-04T11:00:00Z', cat: 'dev', spFact: 5 }];
  const split = L.explainSpikes(L.splitDays(days, merged, new Map([[1, 30], [2, 10]]), 0.2));
  it('splits agents’ spending by the PR cost of each kind, the lead by the ledger', () => {
    const d = split[3];
    assert.equal(d.lead, 80);
    assert.equal(d.fix, 240);
    assert.equal(d.dev, 80);
    assert.equal(d.sp, 8);
  });
  it('explains a day above 1.6× the median of the days before it', () => {
    assert.match(split[3].why, /^\$400 проти звичних ≈ \$100 .*у 4,0 раза більше/);
    assert.match(split[3].why, /Злито 2 PR.*Найбільше змінилась частка/);
    assert.deepEqual(split[3].whyNotes, ['s: примітка']);
    assert.equal(split[1].why, undefined);
  });
  it('PRC-02 (owner, 2026-12-06): a session note of #180 reaches a day only as an excerpt of at most 170 characters', () => {
    const long = new Map([...days].map(([k, v]) => [k, { ...v, notes: new Set([`s: ${'щ'.repeat(400)}`]) }]));
    const d = L.explainSpikes(L.splitDays(long, merged, new Map([[1, 30], [2, 10]]), 0.2))[3];
    assert.equal(d.whyNotes.length, 1);
    assert.ok(d.whyNotes[0].length <= 170, `${d.whyNotes[0].length} characters`);
    assert.ok(d.whyNotes[0].startsWith('s: щщ') && d.whyNotes[0].endsWith('…'));
  });
});

describe('dashboard audit (owner, 2026-12-12)', () => {
  it('a day with no session says agents did not work, not «100% less» with a share shift', () => {
    const day = (usd) => ({ usd, tok: 0, gap: false, gaps: 0, lead: usd * 0.37, unk: 0, notes: new Set() });
    const days = new Map([['2026-12-03', day(300)], ['2026-12-04', day(300)], ['2026-12-05', day(300)], ['2026-12-06', day(0)], ['2026-12-07', day(0)], ['2026-12-08', day(300)]]);
    const merged = [{ number: 9, merged_at: '2026-12-06T10:00:00Z', cat: 'dev', spFact: 3 }];
    const s = L.explainSpikes(L.splitDays(days, merged, new Map(), 0.37));
    // rule changed (owner, 2026-12-26): a merged PR that day means missing data, not idle agents
    assert.match(s[3].why, /^Даних про витрати цього дня немає .*≈ \$300/);
    assert.doesNotMatch(s[3].why, /агенти не працювали \(/);
    assert.match(s[3].why, /Злиті того дня PR \(1\)/);
    assert.match(s[4].why, /сесій цього дня в #180 немає — агенти не працювали/);
    assert.doesNotMatch(s[3].why, /на 100% менше|частка/);
    assert.doesNotMatch(s[4].why, /Злиті того дня/);
  });
  it('the runway counts open rows of every release not yet released, per release, largest first on the page', () => {
    const rels = [{ key: 'poc', name: 'PoC' }, { key: 'main-flows', name: 'Головні флоу' }, { key: 'cloud', name: 'Хмара' }];
    const rows = [{ rel: 'cloud', sp: 8 }, { rel: 'main-flows', sp: 13 }, { rel: 'cloud', sp: 5 }, { rel: 'poc', sp: 2 }];
    assert.deepEqual(L.runwayByRelease(rows, rels), [{ key: 'poc', name: 'PoC', sp: 2 }, { key: 'main-flows', name: 'Головні флоу', sp: 13 }, { key: 'cloud', name: 'Хмара', sp: 13 }]);
    const S = read('tools/progress-dashboard/state.mjs');
    assert.doesNotMatch(S, /waveFiles\.slice\(-2\)/, 'the runway no longer takes only the two newest waves');
  });
  it('the runway leaves out closed rows and rows of a done release, splits rows waiting for the owner, and its parts add up', () => {
    const rels = [{ key: 'poc', name: 'PoC' }, { key: 'main-flows', name: 'Головні флоу' }, { key: 'cloud', name: 'Хмара' }];
    const row = (file, rel, sp, o = {}) => ({ file, row: String(sp), title: `t${sp}`, rel, sp, closed: false, needsOwner: false, ...o });
    const rows = [row('poc-wave-1.md', 'poc', 3), row('wave-8.md', 'main-flows', 13), row('wave-8.md', 'main-flows', 5, { closed: true }),
      row('wave-9.md', 'cloud', 8), row('wave-9.md', 'cloud', 2, { needsOwner: true }), row('wave-7.md', 'mystery', 1)];
    const r = L.runwayOf(rows, rels, ['done', 'active', 'planned']);
    assert.equal(r.freeSp, 13 + 8 + 1, 'the done PoC and the merged row are out; a release missing from releases.md counts');
    assert.equal(r.ownerSp, 2);
    assert.deepEqual(r.waves, ['wave-8', 'wave-9', 'wave-7']);
    assert.deepEqual(r.ownerRows, [{ file: 'wave-9.md', row: '2', title: 't2', sp: 2 }]);
    assert.deepEqual(r.rels.map((x) => [x.name, x.sp]), [['Головні флоу', 13], ['Хмара', 8], ['mystery', 1]]);
    assert.equal(r.rels.reduce((a, x) => a + x.sp, 0), r.freeSp, 'the listed releases add up to the total');
  });
  it('the week’s used USD is the record plus the rate, not below the latest reading priced at the median capacity', () => {
    const H = 3600e3, reset = Date.parse('2026-12-10T02:00:00Z'), now = reset + 48 * H;
    const base = { cap: 1000, pct: 40, readAt: new Date(reset + 40 * H).toISOString(), lastReset: reset, usedRec: 200, rate: 2 / H, now, recTo: reset + 44 * H };
    assert.equal(L.usedEstimate(base), 416, 'the reading (1000 × 40 %) plus 8 h × $2 since it beats the record 200 + 4 h × $2');
    assert.equal(L.usedEstimate({ ...base, readAt: new Date(now).toISOString() }), 400, 'a reading taken now is the estimate');
    assert.equal(L.usedEstimate({ ...base, pct: 10 }), 208, 'a lower reading leaves the record plus the rate');
    assert.equal(L.usedEstimate({ ...base, readAt: new Date(reset - H).toISOString() }), 208, 'a reading from before the reset is last week’s');
    assert.equal(L.usedEstimate({ ...base, cap: null }), 208, 'no capacity, no floor');
    assert.equal(L.usedEstimate({ ...base, pct: 0, recTo: reset - 10 * H }), 200 + 48 * 2, 'a record that ends before the reset runs the rate from the reset');
  });
  // owner, 2026-12-12 («як рахується цей предікшн?»): the 7-day calendar average ($95 a day) counted the idle days after
  // the previous limit ran out and today, not yet in the ledger, as $0, while this week used 63 % of the limit in 2.7 days
  it('the limit pace is this week’s own: the latest reading, else the ledger since the reset, else the previous week', () => {
    const H = 3600e3, reset = Date.parse('2026-12-10T02:00:00Z');
    const live = { cap: 1518, pct: 63, readAt: '2026-12-12T19:27:57Z', lastReset: reset, usedRec: 555.7, recTo: Date.parse('2026-12-11T23:15:00Z'), prevWeekUsd: 1500 };
    const p = L.limitPace(live);
    assert.equal(p.from, 'reading');
    assert.ok(Math.abs(p.days - 2.727) < 0.01);
    assert.ok(Math.abs(p.perDay - (1518 * 0.63) / p.days) < 1e-9 && p.perDay > 340 && p.perDay < 360, `≈ $350 a day, not $95: ${p.perDay}`);
    const left = 1518 * 0.37 / p.perDay;
    assert.ok(left < 2, 'at this pace the rest of the limit lasts under 2 days, well before the reset on the 17th');
    // a reading from last week, or one taken less than half a day into the week: the ledger since the reset
    const rec = L.limitPace({ ...live, readAt: new Date(reset - H).toISOString() });
    assert.deepEqual([rec.from, Math.round(rec.perDay)], ['record', Math.round(555.7 / ((live.recTo - reset) / (24 * H)))]);
    assert.equal(L.limitPace({ ...live, readAt: new Date(reset + 6 * H).toISOString() }).from, 'record');
    assert.equal(L.limitPace({ ...live, cap: null }).from, 'record', 'no capacity, no price for the reading');
    // the first hours of a week: the previous week ÷ 7
    const early = L.limitPace({ ...live, readAt: new Date(reset - H).toISOString(), recTo: reset + 3 * H, usedRec: 40 });
    assert.deepEqual([early.from, early.perDay], ['prevWeek', 1500 / 7]);
    assert.equal(L.limitPace({ ...live, readAt: new Date(reset - H).toISOString(), usedRec: 0, prevWeekUsd: undefined }).perDay, 0);
    const days = (Date.parse(live.readAt) - reset) / (24 * H);
    assert.equal(L.limitPace({ ...live, pct: 120 }).perDay, (live.cap * 1.2) / days, 'over 100 % stays a finite pace');
    assert.ok(L.limitPace({ ...live, pct: -5 }).perDay < 0, 'a negative reading gives a negative pace (state.mjs then shows no end)');
  });
  it('sessions outside the lead (owner-session records) are counted beside the lead’s ledger, in the categories of their split', () => {
    const until = new Date('2026-12-12T21:00:00Z');
    const recs = [
      { kind: 'pr', pr: 1, days: [{ date: '2026-12-12' }] },
      { kind: 'owner-session', date: '2026-12-11', source: 'cloud', session: 'a', title: 'Дашборд', usd: 30 },
      { kind: 'owner-session', date: '2026-12-12', source: 'local', session: 'b', title: '—', usd: 12 },
      { kind: 'owner-session', date: '2026-12-12', source: 'cloud', session: 'c', title: 'x', usd: null },
      { kind: 'owner-session', date: '2026-12-13', source: 'cloud', session: 'd', usd: 5 },
      { kind: 'owner-session', date: 'bad', usd: 5 },
    ];
    const o = L.otherSessions(recs, until);
    assert.deepEqual(o.map((x) => [x.start.toISOString().slice(0, 10), x.usd, x.other]), [['2026-12-11', 30, true], ['2026-12-12', 12, true], ['2026-12-12', null, true]],
      'only owner-session records up to today; a record without a sum stays a gap');
    assert.equal(+o[1].end, +until, 'today’s record ends now');
    assert.match(o[0].note, /хмарна\): Дашборд/u);
    assert.doesNotMatch(o[1].note, /—/u, 'a record without a title names none');
    const lead = { name: 'ведучий', start: new Date('2026-12-11T00:00:00Z'), end: new Date('2026-12-11T23:59:00Z'), usd: 100, tok: 1, leadShare: 0.3 };
    const days = L.spreadDays([lead, ...o], until);
    const split = L.splitDays(days, [{ number: 1, merged_at: '2026-12-11T10:00:00Z', cat: 'dev', spFact: 3 }], new Map([[1, 70]]), 0.3);
    const d11 = split.find((d) => d.day === '2026-12-11'), d12 = split.find((d) => d.day === '2026-12-12');
    // a record without split or category is «Вимоги» (the owner's step fallback); it is not split by the day's PRs
    assert.deepEqual([d11.total, d11.own, d11.req, d11.lead, d11.dev], [130, 30, 30, 30, 70]);
    assert.equal(L.CATS.reduce((a, c) => a + d11[c], 0), d11.total);
    assert.deepEqual([d12.total, d12.own, d12.req, d12.gap], [12, 12, 12, true]);
    assert.deepEqual(L.CATS, ['dev', 'req', 'proc', 'fix', 'lead']);
    const tok = (model) => [{ model, input: 0, cacheWrite: 0, cacheRead: 1e6, output: 0 }];
    const price = (t) => (t.model === 'opus' ? t.cacheRead / 1e6 : null);
    const priced = L.otherSessions([
      { kind: 'owner-session', date: '2026-12-12', source: 'local', session: 'e', usd: null, tokens: tok('opus') },
      { kind: 'owner-session', date: '2026-12-12', source: 'local', session: 'f', usd: null, tokens: tok('unknown') },
      { kind: 'owner-session', date: '2026-12-12', source: 'cloud', session: 'g', usd: 0, tokens: tok('opus') },
    ], until, price);
    assert.deepEqual(priced.map((x) => x.usd), [1, null, 0], 'without usd the tokens are priced; an unknown model stays a gap; the record’s own usd wins, 0 included');
  });
  it('the forecast takes what is left of a release’s wave rows, the releases.md estimate only without rows', () => {
    const current = { key: 'main-flows', spTotal: 198, spDone: 21 };
    assert.deepEqual(L.forecastSp({ key: 'main-flows', est: { sp: 185, plan: 198, planLeft: 177 } }, current), { sp: 177, unknown: false, from: 'rows' });
    assert.deepEqual(L.forecastSp({ key: 'accounts', est: { sp: 63, plan: 73, planLeft: 25 } }, current), { sp: 25, unknown: false, from: 'rows' });
    // sized from items (not prepared yet): its rows cover a part of it
    assert.deepEqual(L.forecastSp({ key: 'import', est: { sp: 280, spFromItems: true, plan: 37, planLeft: 18 } }, current), { sp: 261, unknown: false, from: 'est' });
    assert.deepEqual(L.forecastSp({ key: 'import', est: { sp: 20, spFromItems: true, plan: 37, planLeft: 18 } }, current), { sp: 18, unknown: false, from: 'rows' });
    assert.deepEqual(L.forecastSp({ key: 'budget', est: { sp: 90, plan: null, planLeft: null } }, current), { sp: 90, unknown: false, from: 'est' });
    assert.deepEqual(L.forecastSp({ key: 'vault', est: { sp: null, plan: null, planLeft: null } }, current), { sp: null, unknown: true, from: 'est' });
  });
});

describe('the page', () => {
  const PAGE = read('tools/progress-dashboard/owner.html');
  it('reads state.json, says «немає даних» without it and links the main page', () => {
    assert.match(PAGE, /fetch\("state\.json"/);
    assert.match(PAGE, /немає даних/);
    assert.match(PAGE, /href="\.\/"/);
  });
  // Escaping itself is probed in jsdom: test/owner-escape.dom.mjs (#1291), run by the `web` job of PR checks.
  it('links only to GitHub or within the page', () => {
    assert.match(PAGE, /l\.href\.startsWith\("#"\) \|\| l\.href\.startsWith\("https:\/\/github\.com\/"\)/);
  });
  it('answers are prefilled GitHub issues; the page posts one itself only with the owner key, only to api.github.com', () => {
    assert.match(PAGE, /issues\/new\?\$\{new URLSearchParams\(\{ title, body, labels: "owner-answer" \}\)\}/);
    assert.doesNotMatch(PAGE, /XMLHttpRequest|sendBeacon/);
    // two POSTs: the answer, and the visit issue created once with the owner's key (owner, 2026-12-07); both to /issues
    assert.equal(PAGE.match(/method: "POST"/g)?.length, 2);
    assert.match(PAGE, /if \(ownerApi\) \(async \(\) => \{[\s\S]*?ownerApi\(`\/repos\/\$\{REPO\}\/issues`, \{ method: "POST"/);
    assert.match(PAGE, /fetch\("https:\/\/api\.github\.com" \+ path/);
    assert.match(PAGE, /api\(`\/repos\/\$\{REPO\}\/issues`, \{ method: "POST"/);
    assert.match(PAGE, /if \(!a \|\| !a\.href\.startsWith\(`\$\{GH\}\/issues\/new\?`\)/);
    // without the key nothing is posted: the page offers the key setup or GitHub, and returns before the POST (#1298)
    const click = PAGE.slice(PAGE.indexOf('if (!a || !a.href.startsWith(`${GH}/issues/new?`)'), PAGE.indexOf('method: "POST"'));
    assert.match(click, /if \(!tok\) \{[\s\S]*?\n {6}return;\n {4}\}\n {4}e\.preventDefault\(\);/);
    assert.match(PAGE, /localStorage\.getItem\(KEY\)/);
  });
});

describe('owner actions parsed from the plans', () => {
  it('reads the wave plan questions with options and the recommendation', () => {
    const md = '## Що потрібно від власника\n\nВступ.\n\n2. **Де будувати чеки** (розділ; тип П). Контекст `x`. Варіанти: а) у\n   import; б) у budget. Рекомендація: а) — дешевше.\n\n**Рішення ведучого:** інше\n';
    assert.deepEqual(L.waveQuestions(md), [{ n: '2', title: 'Де будувати чеки', type: 'П', context: 'Контекст x.', rec: 'а', recNote: 'дешевше.',
      options: [{ k: 'а', text: 'у import' }, { k: 'б', text: 'у budget' }] }]);
  });
  it('reads the acceptance scenarios table', () => {
    const md = '## Сценарії приймання\n\n| # | Сценарій | Джерело | Кроки | Так, коли |\n| ---: | --- | --- | --- | --- |\n| 1 | Вхід | FLW-01 | Реєстрація | Є простір |\n\n## Далі\n';
    assert.deepEqual(L.acceptanceScenarios(md), [{ n: '1', name: 'Вхід', src: 'FLW-01', steps: 'Реєстрація', yes: 'Є простір' }]);
  });
});

describe('what the owner already answered, and what the agents decided without the owner', () => {
  it('finds an answer from the decision log by the same PR and a shared word of the item', () => {
    const md = '# Відповіді власника\n\n2. **Де будувати чеки (#1184)**. **Схвалено а).** Пояснення.\n3. **Інше питання (#1184)**. Без відповіді.\n';
    const a = L.ownerLogAnswers([{ file: '2026-12-05-owner-answers.md', md }]);
    assert.deepEqual(a.map((x) => [x.date, x.n, x.answer, x.refs]), [['2026-12-05', '2', 'Схвалено а).', ['#1184']]]);
    assert.equal(L.findLoggedAnswer(a, { prs: ['#1184'], title: 'Де будувати чеки: import чи budget' })?.n, '2');
    assert.equal(L.findLoggedAnswer(a, { prs: ['#999'], title: 'Де будувати чеки' }), null);
  });
  it('lists the decisions marked «власник не схвалював»', () => {
    const md = '- Рішення ведучого (2026-12-05; власник не схвалював): робимо так.\n- Рішення власника (2026-12-05): інше.\n';
    assert.deepEqual(L.unapprovedDecisions(md).map((d) => [d.who, d.date, d.text.trim()]), [['ведучого', '2026-12-05', 'робимо так.']]);
  });
  it('reads the weight the agent gave the decision, and leaves it empty when there is none', () => {
    const md = '- Рішення ведучого (2026-12-05; власник не схвалював; вага: гроші): платний план.\n- Рішення автора (2026-12-05; власник не схвалював): без ваги.\n- Рішення агента (2026-12-04; власник не схвалював; вага: дрібне): назва кнопки.\n';
    assert.deepEqual(L.unapprovedDecisions(md).map((d) => d.w), ['гроші', null, 'дрібне']);
  });
  it('the page has the stuck, money, scope and estimate blocks, the 5-minute block and folded cloud and risks', () => {
    const PAGE = read('tools/progress-dashboard/owner.html');
    for (const id of ['stuckbox', 'wastebox', 'scopebox', 'estbox', 'quick', 'cloudsum', 'risksum']) assert.match(PAGE, new RegExp(`id="${id}"`));
    assert.doesNotMatch(PAGE, /blocksSp/);
    assert.match(PAGE, /<details class="fold"[^>]*>[\s\S]*?id="cloudsum"/);
    // review #1317, items 1 and 5: a button keeps its own line box, and a folded card does not stretch to its neighbour
    assert.match(PAGE, /\.btn\{all:unset;display:inline-block;/);
    assert.match(PAGE, /section:has\(>details\.fold:not\(\[open\]\)\)\{align-self:start\}/);
  });
  it('the page marks answered items by owner-key and sends the limit reading under its own label', () => {
    const PAGE = read('tools/progress-dashboard/owner.html');
    assert.match(PAGE, /<!-- owner-key: \$\{key\} -->/);
    assert.match(PAGE, /<!-- owner-limit \$\{v\} -->/);
    assert.match(PAGE, /null, "owner-limit"\)/);
    assert.match(PAGE, /<!-- owner-decision \$\{file\} \$\{v\} -->/);
    assert.match(PAGE, /const list = live \?\? D\.answers;/);
    assert.match(PAGE, /<div class="act" data-key="q:\$\{esc\(q\.id\)\}">/);
  });
});

describe('release plan → the phases of the release table', () => {
  const md = read('docs/plans/releases.md');
  const rels = L.parseReleases(md);
  it('reads every release row of the real plan with key, SP and waves', () => {
    assert.equal(rels[0].key, 'poc');
    assert.ok(rels.length >= 20);
    for (const r of rels) assert.ok(r.name && r.waves, r.key);
  });
  it('gives a release the DoD it inherits, so conditions are shown per release', () => {
    const cond = L.releaseConditions(md, rels.map((r) => r.key));
    assert.ok(cond('poc').dod.length > 0);
    assert.ok(cond('accounts').dod.length >= cond('poc').dod.length, 'later releases inherit the DoD');
    assert.ok(cond('accounts').dod.some((d) => d.from === 'poc'));
  });
});

describe('cleanFcHistory', () => {
  it('PRC-02 (owner, 2026-12-06): the forecast history from the published state.json keeps only well-formed points', () => {
  assert.deepEqual(L.cleanFcHistory(null, ['poc']), []);
  assert.deepEqual(L.cleanFcHistory({ date: '2026-12-01' }, ['poc']), []);
  assert.deepEqual(L.cleanFcHistory([
    { date: '2026-12-02', rel: { poc: '2026-12-20', x: '2027-01-01', mvp: '<img src=x onerror=alert(1)>' } },
    { date: '<b>2026-12-01</b>', rel: { poc: '2026-12-19' } },
    { date: '2026-12-01', rel: { poc: '2026-12-19', mvp: '2027-03-01' }, extra: 1 },
    'junk', null,
  ], ['poc', 'mvp']), [
    { date: '2026-12-01', rel: { poc: '2026-12-19', mvp: '2027-03-01' } },
    { date: '2026-12-02', rel: { poc: '2026-12-20' } },
  ]);
});
});

describe('security guards of the page with the owner key (security review #1292)', () => {
  const PAGE = read('tools/progress-dashboard/owner.html');
  const SCRIPT = PAGE.slice(PAGE.indexOf('<script>'));
  it('PRC-02 (owner, 2026-12-06): esc() escapes the double quote, so no attribute can be closed by data', () => {
    const esc = new Function(`return ${SCRIPT.match(/const esc = (\(s\) => [^\n]+);\n/)[1]}`)();
    assert.equal(esc(`"'><img src=x>&`), '&quot;\'&gt;&lt;img src=x&gt;&amp;');
  });
  it('PRC-02 (owner, 2026-12-06): the jsdom escaping probe (#1291) runs in PR checks, with jsdom pinned in the root', () => {
    const pkg = JSON.parse(read('package.json'));
    assert.match(pkg.devDependencies.jsdom ?? '', /^\d+\.\d+\.\d+$/u);
    const ci = read('.github/workflows/pr-checks.yml');
    const web = ci.slice(ci.indexOf('\n  web:'), ci.indexOf('\n  secrets:'));
    const install = web.indexOf('pnpm install --frozen-lockfile'), probe = web.indexOf('node --test tools/progress-dashboard/test/owner-escape.dom.mjs');
    assert.ok(install > 0 && probe > install, 'the web job runs the probe after pnpm install');
  });
  it('PRC-02 (owner, 2026-12-06): the owner key goes only to api.github.com, once, and is never logged', () => {
    // state.json (at load, and again by the live refresh: owner, 2026-12-11), the API with the key, and the public PR body for
    // the text under a screenshot (no key: PRC-02 #1315)
    assert.equal(SCRIPT.match(/\bfetch\(/g).length, 4);
    assert.equal(SCRIPT.match(/fetch\("state\.json", \{ cache: "no-store" \}\)/g).length, 2);
    assert.match(SCRIPT, /fetch\(`https:\/\/api\.github\.com\/repos\/\$\{REPO\}\/pulls\/\$\{pr\}`, \{ headers: \{ Accept: "application\/vnd\.github\+json" \} \}\)/);
    assert.match(SCRIPT, /fetch\("state\.json", \{ cache: "no-store" \}\)/);
    assert.equal(SCRIPT.match(/\$\{tok\}/g).length, 1);
    assert.match(SCRIPT, /Authorization: `Bearer \$\{tok\}`/);
    assert.doesNotMatch(SCRIPT, /console\.[a-z]+\([^)]*\btok\b|\+ ?tok\b|\btok ?\+/);
  });
});

describe('cleanFcHistory, hostile shapes (security review #1292)', () => {
  it('PRC-02 (owner, 2026-12-06): a date with anything after it, or a non-string date, is dropped', () => {
    assert.deepEqual(L.cleanFcHistory([
      { date: '2026-12-01<img src=x>', rel: { poc: '2026-12-19' } },
      { date: '2026-12-02', rel: { poc: '2026-12-20<img src=x>' } },
      { date: ['2026-12-03'], rel: { poc: '2026-12-21' } },
      { date: '2026-12-04', rel: { poc: ['2026-12-22'] } },
    ], ['poc']), [{ date: '2026-12-02', rel: {} }, { date: '2026-12-04', rel: {} }]);
  });
  it('PRC-02 (owner, 2026-12-06): state.mjs carries the previous history over only through mergeFcHistory, which cleans it', () => {
    const SRC = read('tools/progress-dashboard/state.mjs');
    assert.equal(SRC.match(/prev\?\.fcHistory/g).length, 1);
    assert.match(SRC, /L\.mergeFcHistory\(prev\?\.fcHistory, KEYS, today,/);
    assert.deepEqual(L.mergeFcHistory([{ date: '2026-12-01<img src=x>', rel: {} }], ['poc'], '2026-12-02', {}), [{ date: '2026-12-02', rel: {} }]);
  });
  it('PRC-02 (owner, 2026-12-06): a damaged published state.json does not stop the build', () => {
    const SRC = read('tools/progress-dashboard/state.mjs');
    assert.match(SRC, /try \{ prev = args\.prev && existsSync\(args\.prev\) \? JSON\.parse\(R\(args\.prev\)\) : null; \} catch/);
  });
});

describe('the page CSP (security review #1292)', () => {
  it('PRC-02 (owner, 2026-12-06): only the page own script runs; it connects only to itself and api.github.com', () => {
    const PAGE = read('tools/progress-dashboard/owner.html');
    const csp = PAGE.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)?.[1];
    assert.ok(csp, 'no CSP meta');
    assert.equal(PAGE.match(/<script[\s>]/g).length, 1);
    const js = PAGE.slice(PAGE.indexOf('<script>') + 8, PAGE.indexOf('</script>'));
    const want = `sha256-${createHash('sha256').update(js, 'utf8').digest('base64')}`;
    assert.match(csp, /(^|; )default-src 'none'(;|$)/);
    assert.ok(csp.includes(`script-src '${want}';`), `put '${want}' into script-src of the CSP meta in owner.html`);
    assert.match(csp, /(^|; )connect-src 'self' https:\/\/api\.github\.com(;|$)/);
    assert.match(csp, /(^|; )img-src 'self' https:\/\/raw\.githubusercontent\.com(;|$)/);
    assert.doesNotMatch(csp, /unsafe-eval|script-src[^;]*unsafe-inline/);
  });
});

// ---------- behaviour of the owner's sections (#1293) ----------
const NOW = new Date('2026-12-06T12:00:00Z');
const hAgo = (h) => new Date(NOW - h * 36e5).toISOString();
const pr = (number, { idle = 1, labels = [], age = 24, body = '' } = {}) => ({ number, title: `PR ${number}`, body, draft: false, labels: labels.map((name) => ({ name })), updated_at: hAgo(idle), created_at: hAgo(age), head: { sha: `s${number}` } });

describe('stuckPrs (#1293)', () => {
  it('PRC-02 (owner, 2026-12-06): a PR is stuck after 48 hours without movement, not after 47', () => {
    const s = L.stuckPrs([pr(1, { idle: 47 }), pr(2, { idle: 48 })], () => [], NOW);
    assert.deepEqual(s.map((p) => [p.n, p.why, p.idleH]), [[2, ['idle'], 48]]);
    assert.equal(L.STUCK_IDLE_H, 48);
  });
  it('PRC-02 (owner, 2026-12-06): a red check or the owner-decision label makes a PR stuck; green and running checks do not', () => {
    const runs = { s1: [{ name: 'web', status: 'completed', conclusion: 'failure' }, { name: 'docs', status: 'completed', conclusion: 'success' }],
      s2: [{ name: 'web', status: 'in_progress', conclusion: null }], s3: [{ name: 'e2e', status: 'completed', conclusion: 'timed_out' }, { name: 'a', status: 'completed', conclusion: 'cancelled' },
        { name: 'b', status: 'completed', conclusion: 'action_required' }, { name: 'c', status: 'completed', conclusion: 'failure' }, { name: 'd', status: 'completed', conclusion: 'failure' }] };
    const s = L.stuckPrs([pr(1), pr(2), pr(3), pr(4, { labels: ['owner-decision', 'sensitive'] }), pr(5, { labels: ['sensitive'] })], (p) => runs[p.head.sha], NOW);
    assert.deepEqual(s.map((p) => [p.n, p.why]), [[1, ['ci']], [3, ['ci']], [4, ['owner']]]);
    assert.deepEqual(s[0].red, ['web']);
    assert.equal(s[1].red.length, 4, 'at most four red checks are named');
    assert.equal(L.stuckPrs([pr(2, { idle: 50 })], (p) => runs[p.head.sha], NOW)[0].pending, 1);
  });
  it('PRC-02 (#1183): only the newest run of a check counts — a cancelled duplicate that later ran green is not red', () => {
    // #1183, head c26e5fe3: traceability cancelled at 00:43:42, then success at 00:44:01 and 09:38
    const runs = { s1: [{ id: 11, name: 'traceability', status: 'completed', conclusion: 'cancelled', completed_at: '2026-12-05T00:43:42Z' },
      { id: 12, name: 'traceability', status: 'completed', conclusion: 'success', completed_at: '2026-12-05T00:44:01Z' },
      { id: 30, name: 'traceability', status: 'completed', conclusion: 'success', completed_at: '2026-12-05T09:38:00Z' }],
    // the other way round: green first, then a newer red run of the same name is red
    s2: [{ id: 21, name: 'web', status: 'completed', conclusion: 'success', completed_at: '2026-12-05T08:00:00Z' },
      { id: 22, name: 'web', status: 'completed', conclusion: 'failure', completed_at: '2026-12-05T08:10:00Z' }],
    // a re-run still in progress replaces the failed run: not red, running
    s3: [{ id: 31, name: 'api', status: 'completed', conclusion: 'failure', completed_at: '2026-12-05T08:00:00Z' },
      { id: 32, name: 'api', status: 'in_progress', conclusion: null, completed_at: null }],
    // the API order is not the run order: the newest is found by id, not by position
    s4: [{ id: 42, name: 'docs', status: 'completed', conclusion: 'success', completed_at: '2026-12-05T08:10:00Z' },
      { id: 41, name: 'docs', status: 'completed', conclusion: 'cancelled', completed_at: '2026-12-05T08:00:00Z' }] };
    const s = L.stuckPrs([pr(1), pr(2), pr(3, { idle: 50 }), pr(4)], (p) => runs[p.head.sha], NOW);
    assert.deepEqual(Object.fromEntries(s.map((p) => [p.n, p.why])), { 2: ['ci'], 3: ['idle'] });
    assert.deepEqual(s.find((p) => p.n === 2).red, ['web']);
    assert.equal(s.find((p) => p.n === 3).pending, 1);
    assert.deepEqual(L.latestRuns(runs.s1).map((r) => r.id), [30]);
  });
  it('PRC-02 (#1302 review): runs without an id are ordered by time — completed_at, else started_at for a run still going', () => {
    const t = (name, conclusion, completed_at, started_at) => ({ name, status: completed_at ? 'completed' : 'in_progress', conclusion, completed_at, started_at });
    const late = [t('web', 'success', '2026-12-05T08:10:00Z'), t('web', 'failure', '2026-12-05T08:00:00Z')];
    assert.deepEqual(L.latestRuns(late).map((r) => r.conclusion), ['success'], 'the later completed_at wins, whatever the list order');
    assert.deepEqual(L.latestRuns([...late].reverse()).map((r) => r.conclusion), ['success']);
    const going = [t('api', 'failure', '2026-12-05T08:00:00Z', '2026-12-05T07:50:00Z'), t('api', null, null, '2026-12-05T08:05:00Z')];
    assert.deepEqual(L.latestRuns(going).map((r) => r.status), ['in_progress'], 'a re-run started after the failure replaces it');
    // a full tie (same id, or no id and the same time): the run listed first stays; a later duplicate does not replace it
    const tieId = [{ id: 7, name: 'x', status: 'completed', conclusion: 'success' }, { id: 7, name: 'x', status: 'completed', conclusion: 'failure' }];
    assert.deepEqual(L.latestRuns(tieId).map((r) => r.conclusion), ['success']);
    const tieAt = [t('y', 'failure', '2026-12-05T08:00:00Z'), t('y', 'success', '2026-12-05T08:00:00Z')];
    assert.deepEqual(L.latestRuns(tieAt).map((r) => r.conclusion), ['failure']);
  });
  it('PRC-02 (owner, 2026-12-06): an owner-decision PR waits for the owner until its body records the decision, then for the lead', () => {
    const ask = '## Open questions for the product owner\n\n1. Курс НБУ чи ЄЦБ?', done = `${ask}\n\nРішення власника (2026-12-05): схвалено а) — курс НБУ.`;
    const s = L.stuckPrs([pr(1, { labels: ['owner-decision'], body: ask }), pr(2, { labels: ['owner-decision'], body: done }), pr(3, { labels: ['owner-decision'], body: null }),
      pr(4, { labels: ['owner-decision'], body: 'Рішення власника (YYYY-MM-DD) — template text only' }), pr(5, { body: done }),
      pr(6, { labels: ['owner-decision'], body: `${ask}\n\nЯк записано «Рішення власника (2026-11-20)» у #900, питання нове.` }),
      pr(7, { labels: ['owner-decision'], body: `${ask}\n\n- Рішення власника (2026-12-05): схвалено а).` })], () => [], NOW);
    // the decision is its own line (optionally a list item); a mention mid-sentence, e.g. citing an older decision, is not one
    assert.deepEqual(s.map((p) => [p.n, p.why]), [[1, ['owner']], [2, ['lead']], [3, ['owner']], [4, ['owner']], [6, ['owner']], [7, ['lead']]]);
  });
  it('PRC-02 (owner, 2026-12-06): the page asks the owner only about PRs without a decision, and says what each reason expects', () => {
    const page = read('tools/progress-dashboard/owner.html');
    assert.match(page, /D\.stuck\.filter\(\(x\) => x\.why\.includes\("owner"\)\)/);
    for (const w of ['owner', 'lead', 'ci', 'idle']) assert.match(page, new RegExp(`${w}: \\{ label: "[^"]+", act: "[^"]+" \\}`), w);
 
    // the page cannot know whether anyone works on a red PR: it says who has to, not that someone does
    assert.match(page, /ci: \{ label: "CI червоний", act: "Від вас нічого: ведучий має розібратися з перевіркою\." \}/);
    assert.doesNotMatch(page, /агент розбирає/);
  });
  it('PRC-02 (owner, 2026-12-06): more reasons first, then the longest idle; a PR without check runs is read as none', () => {
    const s = L.stuckPrs([pr(1, { idle: 60 }), pr(2, { idle: 100 }), pr(3, { idle: 50, labels: ['owner-decision'] })], () => undefined, NOW);
    assert.deepEqual(s.map((p) => [p.n, p.why.length]), [[3, 2], [2, 1], [1, 1]]);
    assert.ok(Math.abs(s[0].age - 1) < 1e-9);
  });
});

describe('reworkCost (#1293)', () => {
  const costOf = (t) => t.usd;
  const rec = (n, at, rounds, roles) => ({ kind: 'pr', pr: n, at, rounds, tokens: Object.entries(roles).map(([role, usd]) => ({ role, usd })) });
  const recs = [rec(1, hAgo(24), 1, { a: 10, r: 4 }), rec(2, hAgo(48), 2, { a: 6, r: 2, f: 3, c: 1 }), rec(3, hAgo(24 * 8), 3, { a: 50, f: 50 }), rec(4, hAgo(2), 2, { a: 9, f: 1 }),
    { kind: 'pr', pr: 5, at: hAgo(2), rounds: 1 }];
  const prCost = new Map(recs.map((r) => [r.pr, (r.tokens ?? []).reduce((a, t) => a + t.usd, 0)]));
  const merged = [{ number: 1, title: 'A', spFact: 2 }, { number: 2, title: 'B', spFact: 1 }, { number: 3, title: 'C', spFact: 1 }];
  const w = L.reworkCost(recs, merged, prCost, costOf, NOW);
  it('PRC-02 (owner, 2026-12-06): seven days of PR records with tokens; rework is the fix (f) and confirmation (c) rounds', () => {
    assert.equal(w.prs7, 3);
    assert.equal(w.usd7, 14 + 12 + 10);
    assert.equal(w.rework7, 3 + 1 + 1);
    assert.equal(w.twoRounds7, 2);
  });
  it('PRC-02 (owner, 2026-12-06): the dearest SP among merged PRs, by cost per SP', () => {
    assert.deepEqual(w.dear, [{ n: 2, title: 'B', usd: 12, sp: 1, rework: 4, rounds: 2 }, { n: 1, title: 'A', usd: 14, sp: 2, rework: 0, rounds: 1 }]);
  });
  it('PRC-02 (owner, 2026-12-06): a record whose PR has no cost entry counts as 0, not NaN', () => {
    const x = L.reworkCost(recs, merged, new Map([...prCost].filter(([n]) => n !== 1)), costOf, NOW);
    assert.equal(x.usd7, 12 + 10);
    assert.deepEqual(x.dear.map((d) => [d.n, d.usd]), [[2, 12], [1, 0]]);
  });
  it('owner, 2026-12-11: the week is the merge, not the day the record was written', () => {
    // PR 1: merged 8 days ago, recorded yesterday → out; PR 3: merged 2 days ago, recorded 8 days ago (impossible but
    // shows the rule) → in; a PR the build does not know keeps the record's day
    const m = [{ number: 1, title: 'A', spFact: 2, merged_at: hAgo(24 * 8) }, { number: 2, title: 'B', spFact: 1, merged_at: hAgo(48) }, { number: 3, title: 'C', spFact: 1, merged_at: hAgo(48) }];
    const x = L.reworkCost(recs, m, prCost, costOf, NOW);
    assert.deepEqual(x.dear.map((d) => d.n).sort(), [2, 3]);
    assert.equal(x.prs7, 3); // 2, 3 and 4 (4 is not in the merged list: its record's day)
  });
  it('PRC-02 (owner, 2026-12-06): state.mjs publishes it with the PRs closed unmerged', () => {
    assert.match(read('tools/progress-dashboard/state.mjs'), /const waste = \{ \.\.\.L\.reworkCost\(prRecs, merged, prCost, costOf, now\), unmerged \};/);
  });
});

describe('estimateAccuracy (#1293)', () => {
  const m = (number, spFact, at, lines = 100) => ({ number, title: `T${number}`, spFact, merged_at: at, lines });
  const merged = [m(1, 2, '2026-11-20T10:00:00Z'), m(2, 5, '2026-11-30T10:00:00Z'), m(3, 1, '2026-12-01T10:00:00Z', 40), m(4, 3, '2026-12-05T10:00:00Z'), m(5, 3, '2026-12-05T11:00:00Z', null)];
  const r = (pr, sp, p10, p90) => ({ kind: 'pr', pr, sp: { sp, p10, p90 } });
  const recs = [r(1, 2, 50, 150), r(2, 2, 50, 150), r(3, 4, 50, 150), r(4, 3), r(5, 3), { kind: 'pr', pr: 6, sp: { sp: 1 } }, { kind: 'pr', pr: 4 }];
  const weeks = [{ start: '2026-11-23T00:00:00.000Z', end: '2026-11-30T00:00:00.000Z' }, { start: '2026-11-30T00:00:00.000Z', end: '2026-12-07T00:00:00.000Z' }];
  const { accuracy, estimates: e } = L.estimateAccuracy(recs, merged, weeks, NOW);
  it('PRC-02 (owner, 2026-12-06): only estimated PRs that merged with a line count are measured', () => {
    assert.deepEqual(accuracy, { n: 4, est: 11, fact: 11 });
    assert.equal(e.n, 4);
  });
  it('PRC-02 (owner, 2026-12-06): within ×0.5–×2 of the estimate, under- and over-estimated, and the overall ratio', () => {
    assert.deepEqual([e.within, e.under, e.over], [2, 1, 1]);
    assert.equal(e.ratio, 1);
  });
  it('PRC-02 (owner, 2026-12-06): the ratio by week; a week without estimated PRs has none', () => {
    assert.deepEqual(e.weeks, [{ start: weeks[0].start, n: 0, ratio: null }, { start: weeks[1].start, n: 3, ratio: 9 / 9 }]);
  });
  it('PRC-02 (owner, 2026-12-06): the five furthest off in 14 days, both ways, with the line range check', () => {
    assert.deepEqual(e.worst.map((c) => [c.n, c.k, c.inRange, c.title]), [[3, 0.25, false, 'T3'], [2, 2.5, true, 'T2'], [4, 1, null, 'T4']]);
  });
});

describe('mergeFcHistory (#1293)', () => {
  it('PRC-02 (owner, 2026-12-06): a second build on the same day replaces that day point', () => {
    const h = L.mergeFcHistory([{ date: '2026-12-05', rel: { poc: '2026-12-19' } }, { date: '2026-12-06', rel: { poc: '2026-12-20' } }], ['poc'], '2026-12-06', { poc: '2026-12-21' });
    assert.deepEqual(h, [{ date: '2026-12-05', rel: { poc: '2026-12-19' } }, { date: '2026-12-06', rel: { poc: '2026-12-21' } }]);
  });
  it('PRC-02 (owner, 2026-12-06): at most 120 points, the oldest dropped', () => {
    const prev = Array.from({ length: 130 }, (_, i) => ({ date: new Date(Date.UTC(2026, 7, 1) + i * 864e5).toISOString().slice(0, 10), rel: {} }));
    const h = L.mergeFcHistory(prev, ['poc'], '2026-12-31', {});
    assert.equal(h.length, 120);
    assert.equal(h[0].date, prev[11].date);
    assert.equal(h.at(-1).date, '2026-12-31');
  });
  it('PRC-02 (owner, 2026-12-06): an unsorted previous history comes out in date order, and today goes to its place', () => {
    const h = L.mergeFcHistory([{ date: '2026-12-07', rel: {} }, { date: '2026-12-01', rel: {} }, { date: '2026-12-04', rel: {} }], ['poc'], '2026-12-05', {});
    assert.deepEqual(h.map((x) => x.date), ['2026-12-01', '2026-12-04', '2026-12-05', '2026-12-07']);
  });
  it('PRC-02 (owner, 2026-12-06): no previous file starts the history with today', () => {
    assert.deepEqual(L.mergeFcHistory(undefined, ['poc'], '2026-12-06', { poc: '2026-12-20' }), [{ date: '2026-12-06', rel: { poc: '2026-12-20' } }]);
  });
});

// ---------- what state.json publishes (#1290) ----------
describe('publicState (#1290)', () => {
  const day = { day: '2026-12-05', gap: false, gaps: 0, total: 3, dev: 1, lead: 1, proc: 0.5, fix: 0.5, leadEst: false, prs: [1], sp: 2, spF: { dev: 2 }, priced: true,
    why: ['spike'], whyNotes: 'короткий уривок', unrec: false, mixByCount: true, req: 0, own: 0, noLead: false, notes: 'нотатка сесії з #180' };
  const base = Object.fromEntries(L.STATE_KEYS.map((k) => [k, k === 'spend' ? { split: [day], weeks: [] } : null]));
  it('PRC-02 (owner, 2026-12-06): the top-level keys are exactly the ones the page shows', () => {
    assert.deepEqual(Object.keys(L.publicState(base)), L.STATE_KEYS);
    assert.deepEqual([...L.STATE_KEYS].sort(), ['actions', 'answers', 'asOf', 'batch', 'cloud', 'cost', 'current', 'dataq', 'decisions', 'estimates', 'fcHistory', 'focus', 'limit', 'pace', 'pocTag',
      'questions', 'recent', 'releases', 'relPrice', 'repo', 'risks', 'runway', 'schema', 'scope', 'sha', 'shots', 'spend', 'stuck', 'quality', 'waste', 'main', 'chat', 'research'].sort());
  });
  it('PRC-02 (owner, 2026-12-06): the session notes of #180 stay out; a day keeps only its allowlisted fields', () => {
    const d = L.publicState(base).spend.split[0];
    assert.equal(d.notes, undefined);
    assert.deepEqual(Object.keys(d), L.DAY_KEYS);
    assert.equal(d.whyNotes, 'короткий уривок');
    assert.ok(!L.DAY_KEYS.includes('notes'));
  });
  it('PRC-02 (owner, 2026-12-06): an unknown top-level key stops the build instead of being published', () => {
    assert.throws(() => L.publicState({ ...base, sessions: [] }), /sessions/);
  });
  it('PRC-02 (owner, 2026-12-06): state.mjs writes state.json only through publicState', () => {
    const SRC = read('tools/progress-dashboard/state.mjs');
    assert.equal(SRC.match(/writeFileSync\(/g).length, 1);
    assert.match(SRC, /writeFileSync\(args\.out, `\$\{JSON\.stringify\(L\.publicState\(\{/);
  });
});

describe('owner answers that lost their label (#1298)', () => {
  const iss = (number, body, extra = {}) => ({ number, body, ...extra });
  it('PRC-02 (owner, 2026-12-06): the owner’s answers are found by the label or by the page marker, once each', () => {
    const labelled = [iss(5, '<!-- owner-key: q:Q-001 -->'), iss(9, 'no marker, labelled by the lead')];
    const own = [iss(5, '<!-- owner-key: q:Q-001 -->'), iss(7, '<!-- owner-key: q:Q-034 -->\nВідповідь'), iss(8, 'an issue of the lead'), iss(6, null),
      iss(4, '<!-- owner-key: q:Q-002 -->', { pull_request: {} }), iss(3, '<!-- owner-limit 40 -->')];
    assert.deepEqual(L.ownerIssues(labelled, own, '<!-- owner-key: ').map((i) => i.number), [5, 7, 9]);
    assert.deepEqual(L.ownerIssues([], own, '<!-- owner-limit ').map((i) => i.number), [3]);
    assert.deepEqual(L.ownerIssues([], [], '<!-- owner-key: '), []);
  });
  it('PRC-02 (owner, 2026-12-06): state.mjs reads only the owner’s own recent issues besides the labelled ones', () => {
    const src = read('tools/progress-dashboard/state.mjs');
    assert.match(src, /issues\?creator=\{owner\}&state=all&since=\$\{/);
    assert.match(src, /L\.ownerIssues\(ghAll\('repos\/\{owner\}\/\{repo\}\/issues\?labels=owner-answer[^']*'\), ownerRecent, '<!-- owner-key: '\)/);
    assert.match(src, /L\.ownerIssues\(ghAll\('repos\/\{owner\}\/\{repo\}\/issues\?labels=owner-limit[^']*'\), ownerRecent, '<!-- owner-limit '\)/);
  });
  it('PRC-02 (owner, 2026-12-06): an answer the owner opens rebuilds the page; nobody else’s issue does', () => {
    const wf = read('.github/workflows/progress-dashboard.yml');
    assert.match(wf, /\n {2}issues:\n {4}types: \[opened, labeled, closed, reopened\]\n/);
    const cond = wf.match(/build:\n(?:.*\n)*? {4}if: >-\n((?: {6}.*\n)+)/)?.[1].replace(/\s+/g, ' ').trim();
    assert.equal(cond, "github.ref == 'refs/heads/main' && (github.event_name != 'issues' || (github.event.issue.user.login == github.repository_owner && (contains(github.event.issue.body, '<!-- owner-key: ') || contains(github.event.issue.body, '<!-- owner-limit '))))");
    // no value of the issue is put into a shell command
    assert.doesNotMatch(wf.replace(/ {4}if: >-\n(?: {6}.*\n)+/, ''), /github\.event\.issue/);
  });
});

describe('pocExit: every PoC exit condition with who is on it (owner, 2026-12-07)', () => {
  const rows = [['2. Власник проходить сценарії', 'у роботі', '', ''], ['3. Агент-оцінювач проходить застосунок', 'вручну', '', ''],
    ['5. Немає відкритих проблем', 'виконано', '', ''], ['6. Базу можна **зберегти** у [файл](x.md)', 'вручну', '', '']];
  const actions = [{ cond: '2', owner: true }, { cond: '3', owner: false }, { cond: '6', owner: true }];
  it('condition 1 from the plan rows, one condition per `who`, and the counts in the title', () => {
    const r = L.pocExit({ rows: 58, rowsClosed: 56 }, rows, actions);
    assert.deepEqual(r.all.map((c) => [c.cond, c.who, c.status]), [['1', 'agents', 'злито 56 з 58 рядків'], ['2', 'owner', 'у роботі'],
      ['3', 'agents', 'вручну'], ['5', 'done', 'виконано'], ['6', 'owner', 'вручну']]);
    assert.equal(r.all[4].what, 'Базу можна зберегти у файл');
    assert.equal(r.title, 'Закрити PoC: умов 5 — виконано 1, на вас 2, на агентах 2');
  });
  it('condition 1 is done once every PoC dev row is merged, and absent without dev rows', () => {
    assert.deepEqual(L.pocExit({ rows: 58, rowsClosed: 58 }, [], []).all, [{ cond: '1', what: 'Злито всі заплановані рядки PoC', status: 'виконано', who: 'done' }]);
    assert.equal(L.pocExit({ rows: 0, rowsClosed: 0 }, [], []).all[0].who, 'agents');
    assert.equal(L.pocExit(undefined, rows, actions).all.length, 4);
  });
  it('owner, 2026-12-11: a condition the owner answered waits for the lead, not for the owner', () => {
    const r = L.pocExit({ rows: 58, rowsClosed: 56 }, rows, actions, new Map([['6', '10.12'], ['3', '10.12']]));
    assert.deepEqual(r.all.map((c) => [c.cond, c.who]), [['1', 'agents'], ['2', 'owner'], ['3', 'agents'], ['5', 'done'], ['6', 'sent']]);
    assert.equal(r.all[4].status, 'ви надіслали 10.12, ведучий ще не обробив');
    assert.equal(r.title, 'Закрити PoC: умов 5 — виконано 1, чекає ведучого 1, на вас 1, на агентах 2');
  });
  it('owner, 2026-12-11: an answer the lead closed, with exit-poc not yet updated, says so and stays off the owner', () => {
    const r = L.pocExit({ rows: 58, rowsClosed: 56 }, rows, actions, new Map([['6', { at: '10.12', handled: true }]]));
    const c6 = r.all.find((c) => c.cond === '6');
    assert.equal(c6.who, 'sent');
    assert.equal(c6.status, 'ви надіслали 10.12, ведучий обробив, але ще не позначив умову');
  });
  it('a confirmed «виконано» wins over «надіслано»', () => {
    const r = L.pocExit({ rows: 58, rowsClosed: 56 }, rows, actions, new Map([['5', '10.12']]));
    const c5 = r.all.find((c) => c.cond === '5');
    assert.equal(c5.who, 'done');
    assert.equal(c5.status, 'виконано');
  });
});

describe('pocSent: PoC conditions answered from the page, not yet handled (owner, 2026-12-11)', () => {
  const scen = [{ n: '1', name: 'Вхід' }, { n: '2', name: 'Бюджет' }, { n: '3', name: 'Справжні виписки' }];
  const a = (keys, created, state = 'open', by = 'minakovval', app = false, reason = null) => ({ keys, created, state, by, app, reason });
  const dates = (m) => [...m].map(([n, v]) => [n, v.at]);
  it('a condition by its own key; 2 by every scenario but the real statements, 4 by the real statements', () => {
    const m = L.pocSent([a(['scen:poc:1', 'scen:poc:2', 'scen:poc:3'], '2026-12-10T23:18:20Z'), a(['cond:poc:5'], '2026-12-11T09:00:00Z')], scen);
    assert.deepEqual(dates(m).sort(), [['2', '10.12'], ['4', '10.12'], ['5', '11.12']]);
    assert.ok([...m.values()].every((v) => v.handled === false));
  });
  it('a part of the scenarios is not condition 2; the latest answer gives the date', () => {
    assert.deepEqual([...L.pocSent([a(['scen:poc:1'], '2026-12-10T00:00:00Z'), a(['scen:poc:3'], '2026-12-09T00:00:00Z')], scen)].map(([n]) => n), ['4']);
    assert.deepEqual(dates(L.pocSent([a(['scen:poc:1'], '2026-12-08T00:00:00Z'), a(['scen:poc:2'], '2026-12-09T00:00:00Z')], scen)), [['2', '09.12']]);
  });
  it('owner, 2026-12-11: an answer the lead closed as handled still stands until exit-poc says «виконано»; a withdrawn one does not', () => {
    const k = ['cond:poc:5'], t = '2026-12-11T09:00:00Z';
    assert.deepEqual([...L.pocSent([a(k, t, 'closed', 'minakovval', false, 'completed')], scen)], [['5', { at: '11.12', handled: true }]]);
    assert.deepEqual([...L.pocSent([a(k, t, 'closed')], scen)], [['5', { at: '11.12', handled: true }]]);
    assert.deepEqual([...L.pocSent([a(k, t, 'closed', 'minakovval', false, 'not_planned')], scen)], []);
    // one of the scenarios still open: the condition is not handled yet
    assert.deepEqual([...L.pocSent([a(['scen:poc:1'], t, 'closed'), a(['scen:poc:2'], t)], scen)], [['2', { at: '11.12', handled: false }]]);
    assert.deepEqual([...L.pocSent([a(['scen:poc:1', 'scen:poc:2'], t, 'closed')], scen)], [['2', { at: '11.12', handled: true }]]);
  });
  it('only the owner\'s own issue counts: another login or a GitHub-app post does not', () => {
    const k = ['cond:poc:5'], t = '2026-12-11T09:00:00Z';
    assert.deepEqual([...L.pocSent([a(k, t, 'open', 'someone-else')], scen)], []);
    assert.deepEqual([...L.pocSent([a(k, t, 'open', 'minakovval', true)], scen)], []);
    assert.deepEqual([...L.pocSent([a(k, t, 'open', null)], scen)], []);
    assert.deepEqual(dates(L.pocSent([a(k, t, 'open', 'minakovval')], scen)), [['5', '11.12']]);
    assert.deepEqual(dates(L.pocSent([a(k, t, 'open', 'someone-else'), a(k, '2026-12-09T00:00:00Z')], scen)), [['5', '09.12']]);
  });
});

describe('forecast history: what each point was computed from (`why`, owner 2026-12-07)', () => {
  it('fcWhy keeps per release the SP left in it and before it, and the speed; a release without SP is left out', () => {
    const w = L.fcWhy([{ key: 'poc', sp: 30, cumSp: 30 }, { key: 'mvp', sp: 280, cumSp: 310 }, { key: 'x', sp: null, cumSp: 310, unknown: true }], 513.4);
    assert.deepEqual(w, { sp: { poc: 30, mvp: 280 }, before: { poc: 0, mvp: 30 }, spw: 513.4 });
    assert.deepEqual(L.fcWhy(null, NaN), { sp: {}, before: {}, spw: null });
  });
  it('mergeFcHistory stores it with today\'s point and keeps it on older ones; a point without it stays as it was', () => {
    const why = { sp: { poc: 30 }, before: { poc: 0 }, spw: 500 };
    const h = L.mergeFcHistory([{ date: '2026-12-05', rel: { poc: '2026-12-19' } }], ['poc'], '2026-12-06', { poc: '2026-12-20' }, 120, why);
    assert.deepEqual(h, [{ date: '2026-12-05', rel: { poc: '2026-12-19' } }, { date: '2026-12-06', rel: { poc: '2026-12-20' }, why }]);
    assert.deepEqual(L.mergeFcHistory(h, ['poc'], '2026-12-07', {})[1], { date: '2026-12-06', rel: { poc: '2026-12-20' }, why });
  });
  it('a hostile `why` from gh-pages keeps only numbers of known keys', () => {
    const [p] = L.cleanFcHistory([{ date: '2026-12-05', rel: {}, why: { sp: { poc: '30<img>', mvp: 5, evil: 1, x: -1 }, before: 'no', spw: Infinity, more: 1 } }], ['poc', 'mvp', 'x']);
    assert.deepEqual(p, { date: '2026-12-05', rel: {}, why: { sp: { mvp: 5 }, before: {}, spw: null } });
    assert.deepEqual(L.cleanFcHistory([{ date: '2026-12-05', rel: {}, why: 'text' }], ['poc']), [{ date: '2026-12-05', rel: {} }]);
  });
  it('state.mjs passes the forecast and the speed to the history', () => {
    assert.match(read('tools/progress-dashboard/state.mjs'), /L\.fcWhy\(limitBox\.forecast, limitBox\.spPerWeek\?\.mid\)/u);
  });
});

describe('journalSessions — days after the #180 ledger come from the journal (owner, 2026-12-11)', () => {
  const t = (n, model = 'opus') => ({ model, input: n, cacheWrite: 0, cacheRead: 0, output: 0 });
  const d = (date, n) => ({ date, input: n, cacheWrite: 0, cacheRead: 0, output: 0 });
  const cost = (x) => (x.model === 'unknown' ? null : (x.input + x.cacheWrite + x.cacheRead + x.output) / 1e6);
  const recs = [
    { kind: 'lead-day', date: '2026-12-06', tokens: [t(9e6)] },
    { kind: 'lead-day', date: '2026-12-07', tokens: [t(2e6)] },
    { kind: 'pr', pr: 1, tokens: [t(4e6)], days: [d('2026-12-06', 1e6), d('2026-12-07', 3e6)] },
    { kind: 'pr', pr: 2, tokens: [t(2e6)], days: [d('2026-12-08', 2e6)] },
    { kind: 'pr', pr: 3, tokens: [t(1e6)], days: [d('2026-12-12', 1e6)] },
  ];
  const until = new Date('2026-12-08T10:00:00Z');
  const s = L.journalSessions(recs, '2026-12-06', cost, until);
  it('one session per whole UTC day after the ledger, none past the build time', () => {
    assert.deepEqual(s.map((x) => x.name), ['журнал 2026-12-07', 'журнал 2026-12-08']);
    assert.equal(+s[0].end, +new Date('2026-12-07T23:59:00Z'));
    assert.equal(+s[1].end, +until);
  });
  it('a PR counts only its share of the day; the lead day sets leadShare', () => {
    assert.equal(s[0].usd, 2 + 3);
    assert.equal(s[0].tok, 2 + 3);
    assert.equal(s[0].leadShare, 2 / 5);
    assert.equal(s[1].usd, 2);
    assert.equal(s[1].leadShare, 0);
  });
  it('tokens of a model without a price make the day a gap, never $0 (owner, 2026-12-26)', () => {
    const bad = [...recs, { kind: 'lead-day', date: '2026-12-07', tokens: [t(5e6, 'unknown')] }];
    const x = L.journalSessions(bad, '2026-12-06', cost, until)[0];
    assert.deepEqual([x.usd, x.leadShare, x.tok], [null, null, 10]);
  });
  it('spreadDays prices these days like ledger rows', () => {
    const days = L.spreadDays(s, until);
    assert.equal(Math.round(days.get('2026-12-07').usd), 5);
  });
});

describe('release card «Рядки наперед» → dev rows of a release with no wave rows (defect: ui-base)', () => {
  const card = read('docs/plans/release-ui-base.md');
  const titles = ['DS-24: Z1 copy', 'DS-24: UI-base R2 templates', 'DS-24: R6 (1/2) buttons', 'DS-24: R6 (2) codemods', 'DS-24: R7-5 other', 'DS-24: S1л sheet', 'DS-24: R8-5 link', 'DS-25: R1 other'];
  const rows = L.parseCardRows(card, 'ui-base', 'DS-24', titles);
  const by = (id) => rows.find((r) => r.row === id);
  it('AC dev rows: the real card gives dev rows with # / Рядок / PR / SP columns', () => {
    assert.ok(rows.length >= 10);
    assert.ok(rows.every((r) => r.phase === 'dev' && r.rel === 'ui-base'));
    assert.equal(by('R1').sp, 5);
    assert.equal(by('S1л').sp, 2.5);
  });
  it('closed row: a merged «DS-24: <id>» title closes it, with or without «UI-base», with a suffix like «(2)»', () => {
    assert.equal(by('Z1').closed, true);
    assert.equal(by('R2').closed, true);
    assert.equal(by('R6').closed, true);
  });
  it('closed row: S1 is not closed by «S1л», R1 not by another requirement, and no title closes nothing', () => {
    assert.equal(by('S1').closed, false);
    assert.equal(by('S1л').closed, true);
    assert.equal(by('R1').closed, false);
    assert.ok(L.parseCardRows(card, 'ui-base', 'DS-24', []).every((r) => !r.closed));
  });
  it('no false close: «R7-5» is not R7, one title of a 2-PR row (S1) does not close it, no duplicate rows from the estimates table', () => {
    assert.equal(by('R7').closed, false);
    assert.equal(L.parseCardRows(card, 'ui-base', 'DS-24', ['DS-24: S1 part 1']).find((r) => r.row === 'S1').closed, false);
    assert.equal(L.parseCardRows(card, 'ui-base', 'DS-24', ['DS-24: S1 a', 'DS-24: S1 b']).find((r) => r.row === 'S1').closed, true);
    assert.equal(rows.filter((r) => r.row === 'U1').length, 1);
    assert.equal(by('U1').sp, 3);
  });
  it('R8 is estimated now: it counts as an open dev row with its P50', () => {
    assert.equal(by('R8').sp, 12);
    assert.equal(by('R8').closed, false);
  });
  it('rows «не робимо» and «не оцінено» do not count', () => {
    assert.equal(by('R0'), undefined);
    assert.equal(by('W'), undefined);
  });
  it('a release status becomes «active» once a card row is closed, not «preparing»', () => {
    const rel = [{ key: 'ui-base' }];
    const st = (t) => L.releaseStatus(rel, new Set(), () => L.parseCardRows(card, 'ui-base', 'DS-24', t), () => true)[0];
    assert.equal(st([]), 'preparing');
    assert.equal(st(['DS-24: R1']), 'active');
  });
  it('SP «≈ A–B (…)» is the midpoint, a bare number stays, text gives null', () => {
    assert.equal(L.parseSp('≈ 52–56 (основа R1 ≈ 39–40)'), 54);
    assert.equal(L.parseSp('≈ 2-3'), 2.5);
    assert.equal(L.parseSp('63'), 63);
    assert.equal(L.parseSp('не оцінено'), null);
    assert.equal(L.parseSp('≈ 52–56 (…)') != null, true);
  });
  it('SP «≈ N (P10 … · P90 …; …)» is N: the numbers in the note never count (main-flows, owner 2026-12-11)', () => {
    assert.equal(L.parseSp('≈ 117 (P10 73 · P90 171; з них ≈ 9 SP — рядки 11–13 хвилі 6)'), 117);
    assert.equal(L.parseSp('~40'), 40);
    assert.equal(L.parseSp('117 SP'), null, 'a word after the number is not a known form');
  });
  it('items: the first number of the cell, not every digit glued together', () => {
    assert.equal(L.parseCount('≈ 350 (орієнтир: 175 нових AC чернетки, FR і EC за оцінкою)'), 350);
    assert.equal(L.parseCount('~390'), 390);
    assert.equal(L.parseCount('1 вимога (DS-24)'), 1);
    assert.equal(L.parseCount('1 200 пунктів'), 1200);
    assert.equal(L.parseCount('після брифу'), null);
  });
  it('releases.md: no release reads above 1 000 SP or 2 000 items, and every SP cell that starts with a number reads', () => {
    for (const r of L.parseReleases(read('docs/plans/releases.md'))) {
      assert.ok((L.parseSp(r.sp) ?? 0) < 1000, `${r.key}: SP ${r.sp}`);
      // «≈ 120 SP (…)» would read as null and the release would fall back to its item count without a word (2026-12-09)
      if (/^[≈~]?\s*\d/u.test(String(r.sp).trim())) assert.notEqual(L.parseSp(r.sp), null, `${r.key}: SP «${r.sp}» does not read`);
      assert.ok((L.parseCount(r.items) ?? 0) < 2000, `${r.key}: items ${r.items}`);
    }
  });
  it('releases.md: ui-base is «у розробці» and its SP reads as 54', () => {
    const r = L.parseReleases(read('docs/plans/releases.md')).find((x) => x.key === 'ui-base');
    assert.equal(L.parseSp(r.sp), 54);
    assert.match(r.waves, /у розробці/);
    assert.doesNotMatch(r.waves, /на підготовці/);
  });
});

describe('paceByMerge: pace by merge date, SP from the body, the plan row or the diff (owner, 2026-12-11)', () => {
  const now = new Date('2026-12-11T20:00:00Z');
  const pr = (at, body, spFact = 0) => ({ merged_at: at, body, spFact });
  const planSp = (k) => ({ 'wave-6.md 4': 3 })[k] ?? 0;

  it('counts every PR merged in the last 7 days once, by its merge date, and divides by 7', () => {
    const p = L.paceByMerge([
      pr('2026-12-11T10:00:00Z', 'SP: 5 (P10 600 · P50 1 000 · P90 1 800 рядків)', 2),
      pr('2026-12-05T10:00:00Z', 'Рядок плану: wave-6.md №4', 8),
      pr('2026-12-06T10:00:00Z', 'Рядка плану немає.', 2),
      pr('2026-12-07T10:00:00Z', 'no estimate, no files', 0),
      pr('2026-12-04T19:00:00Z', 'SP: 8 (P10 1 500 · P50 2 000 · P90 3 000 рядків)'),
    ], planSp, now);
    assert.equal(p.sp, 5 + 3 + 2 + 0);
    assert.equal(p.perDay, 10 / 7);
    assert.equal(p.prs, 4, 'merged 7 days and 1 hour ago: outside the window');
    assert.deepEqual(p.from, { line: 1, plan: 1, diff: 1, none: 1 });
  });

  it('the estimate in the body wins over the plan row and the diff; a malformed line falls through', () => {
    const body = 'Рядок плану: wave-6.md №4\nSP: 13 (P10 2 000 · P50 3 500 · P90 5 000 рядків)';
    assert.equal(L.paceByMerge([pr('2026-12-10T00:00:00Z', body, 2)], planSp, now).sp, 13);
    const bad = 'Рядок плану: wave-6.md №4\nSP: 4 (P10 2 · P50 1)';
    assert.deepEqual(L.paceByMerge([pr('2026-12-10T00:00:00Z', bad, 2)], planSp, now).from, { line: 0, plan: 1, diff: 0, none: 0 });
  });

  it('no merges: zero pace, not NaN', () => {
    assert.deepEqual(L.paceByMerge([], planSp, now), { sp: 0, perDay: 0, prs: 0, from: { line: 0, plan: 0, diff: 0, none: 0 }, byCat: {} });
  });

  it('splits the SP by PR category, so overhead PRs are visible inside the pace', () => {
    const p = L.paceByMerge([
      { ...pr('2026-12-10T00:00:00Z', 'x', 3), cat: 'dev' },
      { ...pr('2026-12-10T00:00:00Z', 'x', 2), cat: 'proc' },
      { ...pr('2026-12-10T00:00:00Z', 'x', 1), cat: 'dev' },
    ], planSp, now);
    assert.deepEqual(p.byCat, { dev: 4, proc: 2 });
  });
});

describe('limitCapacity: a reading counts the spend of its own limit week (defect: capacity ×3 after a reset)', () => {
  // $100 a day from 3 Dec 02:00 to 12 Dec 02:00: the week of 3–10 Dec costs $700, 10–11 Dec 20:00 costs $175.
  const sessions = [{ start: new Date('2026-12-03T02:00:00Z'), end: new Date('2026-12-12T02:00:00Z'), usd: 900 }];
  const read = (at, pct, resetAt) => ({ at, weeklyUsedPct: pct, resetAt });
  it('a reading after the stored reset is measured from that reset, not from the week before it', () => {
    const cap = L.limitCapacity(sessions, [read('2026-12-11T20:00:00Z', 25, '2026-12-10T02:00:00Z')]);
    assert.ok(Math.abs(cap - 175 / 0.25) < 1e-6); // 42 h × $100 / 24 h; the old code counted from 3 Dec: $875 / 0.25
  });
  it('a reading before the stored reset keeps the week that ends at it', () => {
    const cap = L.limitCapacity(sessions, [read('2026-12-09T02:00:00Z', 60, '2026-12-10T02:00:00Z')]);
    assert.ok(Math.abs(cap - 600 / 0.6) < 1e-6);
  });
});

describe('estSpPrice: the price of an estimated SP comes from the actual SP of all PRs (defect: $3,67 from one day, PRs without an estimate counted in cost only)', () => {
  const wk = (perSp, extra = {}) => ({ perSp, current: false, ...extra });
  it('takes the median of finished weeks without the first one, × actual ÷ estimate', () => {
    const p = L.estSpPrice([wk(5.78), wk(1.76), wk(2.99), wk(1.84), wk(2.14), wk(1.21, { current: true })], 1.16);
    assert.equal(p.weeks, 4);
    assert.equal(p.fact, 2.14);
    assert.ok(Math.abs(p.mid - 2.14 * 1.16) < 1e-9);
    assert.ok(Math.abs(p.lo - 1.76 * 1.16) < 1e-9);
    assert.ok(Math.abs(p.hi - 2.99 * 1.16) < 1e-9);
  });
  it('without an estimate ratio uses the actual price as is', () => {
    const p = L.estSpPrice([wk(9), wk(2), wk(3)], null);
    assert.equal(p.mid, 3);
    assert.equal(p.factVsEst, 1);
  });
  it('with one finished week besides the first, that week is the price and the whole range', () => {
    const p = L.estSpPrice([wk(9), wk(2.5), wk(1, { current: true })], 1.2);
    assert.equal(p.weeks, 1);
    assert.equal(p.fact, 2.5);
    assert.equal(p.mid, 3);
    assert.equal(p.lo, p.hi);
  });
  it('skips weeks without a price and gives null when none is left', () => {
    assert.equal(L.estSpPrice([wk(4), wk(null), wk(2, { current: true })], 1.2), null);
  });
});

describe('honest gaps of the release and spending sections (owner, 2026-12-13)', () => {
  const page = read('tools/progress-dashboard/owner.html');
  it('a plan row is read as a card id, from a path in backticks, with its part', () => {
    assert.deepEqual(L.planRefOf('Рядок плану: release-main-flows.md G10 (частина 3 з 3)'), { key: 'release-main-flows.md G10', part: 3, of: 3 });
    assert.equal(L.planRowOf('Рядок плану: release-main-flows.md №G13'), 'release-main-flows.md G13');
    assert.equal(L.planRowOf('Рядок плану: `docs/plans/release-main-flows.md` G12б. Чернетка'), 'release-main-flows.md G12б');
    assert.equal(L.planRowOf('Рядок плану: `docs/plans/release-main-flows.md`, G11.'), 'release-main-flows.md G11');
    assert.deepEqual(L.planRefOf('Рядок плану: wave-8.md №3 (G0в, частина 2; [release-main-flows.md](x)'), { key: 'wave-8.md 3', part: 2, of: null });
    assert.deepEqual(L.planRefOf('Рядок плану: wave-8.md №1 (G0а). Вимоги'), { key: 'wave-8.md 1', part: null, of: null });
    assert.equal(L.planRowOf('Рядок плану: release-ui-base.md R8-5'), 'release-ui-base.md R8');
    assert.equal(L.planRowOf('без рядка'), null);
  });
  it('card ids name wave rows; the last part closes a row, earlier parts leave it partial', () => {
    const rows = [{ file: 'wave-8.md', row: '13', title: 'G10: Один вхід', rel: 'main-flows' }, { file: 'wave-8.md', row: '11', title: 'G8: BUD-14', rel: 'main-flows' },
      { file: 'wave-8.md', row: '12', title: 'G9: Великий файл', rel: 'main-flows' }, { file: 'wave-5.md', row: '2', title: 'Без картки', rel: 'poc' }];
    const alias = L.rowAliases(rows);
    assert.equal(alias.get('release-main-flows.md G10'), 'wave-8.md 13');
    assert.equal(alias.size, 3);
    const ref = (s) => L.planRefOf(`Рядок плану: ${s}`);
    const c = L.rowClosure([ref('release-main-flows.md G10 (частина 1 з 3)'), ref('release-main-flows.md G10 (частина 3 з 3)'), ref('wave-8.md №11 (частина 1)'),
      ref('release-main-flows.md G9'), null], alias);
    assert.deepEqual([...c.closed].sort(), ['wave-8.md 12', 'wave-8.md 13']);
    assert.deepEqual([...c.partial.keys()], ['wave-8.md 11']);
  });
  it('state.mjs closes wave rows through the aliases, and the page shows a partial row', () => {
    const st = read('tools/progress-dashboard/state.mjs');
    assert.match(st, /const rowsBy = L\.rowClosure\(planRefs, rowAlias\);/);
    assert.match(st, /rowSp\.get\(rowAlias\.get\(k\) \?\? k\)/);
    assert.match(page, /частково, злиті частини:/);
  });
  it('days after the last #180 record are «not written yet», not «$0, agents did not work»', () => {
    const day = (usd) => ({ usd, tok: 0, gap: false, gaps: 0, lead: usd * 0.3, unk: 0, notes: new Set() });
    const days = new Map([['2026-12-08', day(300)], ['2026-12-09', day(300)], ['2026-12-10', day(300)], ['2026-12-11', day(300)], ['2026-12-12', day(0)], ['2026-12-13', day(0)]]);
    const merged = [{ number: 9, merged_at: '2026-12-12T10:00:00Z', cat: 'dev', spFact: 3 }];
    const sp = L.splitDays(days, merged, new Map(), 0.3);
    for (const d of sp) if (d.day > '2026-12-11') Object.assign(d, { gap: true, unrec: true });
    const s = L.explainSpikes(sp);
    assert.match(s[4].why, /ще не записано в #180/);
    assert.doesNotMatch(s[4].why, /агенти не працювали/);
    assert.match(read('tools/progress-dashboard/state.mjs'), /if \(recDay && d\.day > recDay\) Object\.assign\(d, \{ gap: true, unrec: true \}\)/);
  });
  it('a day whose PRs have no cost record is split by PR count, and says so', () => {
    const day = { usd: 100, tok: 0, gap: false, gaps: 0, lead: 20, unk: 0, notes: new Set() };
    const merged = [{ number: 1, merged_at: '2026-12-12T10:00:00Z', cat: 'dev', spFact: 1 }, { number: 2, merged_at: '2026-12-12T11:00:00Z', cat: 'proc', spFact: 1 }];
    const [none] = L.splitDays(new Map([['2026-12-12', day]]), merged, new Map(), 0);
    assert.equal(none.mixByCount, true);
    assert.equal(none.dev, 40);
    const [some] = L.splitDays(new Map([['2026-12-12', day]]), merged, new Map([[1, 5]]), 0);
    assert.equal(some.mixByCount, false);
    assert.match(page, /поділено за кількістю PR/);
  });
  it('«Гроші без результату» says how many PRs merged in 7 days have a cost record', () => {
    const recs = [{ kind: 'pr', pr: 1, at: hAgo(30), rounds: 1, tokens: [{ role: 'a', usd: 2 }] }, { kind: 'pr', pr: 2, at: hAgo(30), rounds: 1 }];
    const merged = [{ number: 1, title: 'A', spFact: 1, merged_at: hAgo(40) }, { number: 2, title: 'B', spFact: 1, merged_at: hAgo(20) }, { number: 3, title: 'C', spFact: 1, merged_at: hAgo(10) },
      { number: 4, title: 'D', spFact: 1, merged_at: hAgo(24 * 9) }];
    const w = L.reworkCost(recs, merged, new Map([[1, 2]]), (t) => t.usd, NOW);
    assert.equal(w.merged7, 3);
    assert.equal(w.recorded7, 1);
    assert.equal(w.recordedMergeUntil, hAgo(40));
    assert.match(page, /Вартість записана лише для \$\{W\.recorded7\} з \$\{W\.merged7\} PR/);
  });
});

describe('every session split by step into the same categories (owner, 2026-12-15)', () => {
  const page = read('tools/progress-dashboard/owner.html');
  const t = (n) => ({ model: 'opus', input: n, cacheWrite: 0, cacheRead: 0, output: 0 });
  const cost = (x) => (x.input + x.cacheWrite + x.cacheRead + x.output) / 1e6;
  const until = new Date('2026-12-14T23:00:00Z');
  it('splitShares reads a split, else the category, else the fallback; unknown keys are left out', () => {
    assert.deepEqual(L.splitShares({ split: { Ведучий: 60, Вимоги: 30, Процеси: 10 } }, 'lead'), { lead: 0.6, req: 0.3, proc: 0.1 });
    assert.deepEqual(L.splitShares({ split: { Розробка: 50, робота: 25, Дефекти: 25 } }, 'req'), { dev: 0.75, fix: 0.25 }, 'an old owner category joins its step category');
    // АН-1: a direction of docs/process/directions.json counts by its group's column
    assert.deepEqual(L.splitShares({ split: { 'Сервер і дані': 50, Планування: 20, 'Дашборд розробки': 20, 'Координація без PR': 10 } }, 'req'), { dev: 0.5, req: 0.2, proc: 0.2, lead: 0.1 });
    assert.deepEqual(L.splitShares({ category: 'зміна обсягу' }, 'lead'), { req: 1 });
    assert.deepEqual(L.splitShares({ category: 'накладні' }, 'req'), { proc: 1 });
    assert.deepEqual(L.splitShares({}, 'lead'), { lead: 1 });
    assert.deepEqual(L.splitShares({ split: { чуже: 100 } }, 'req'), { req: 1 });
    assert.deepEqual(L.splitShares({ split: { Вимоги: 50, чуже: 50 } }, 'lead'), { req: 1 });
  });
  it('the lead’s day goes to its step categories; «Ведучий» is only his coordination; the day’s PR sessions stay with the PRs', () => {
    const recs = [
      { kind: 'lead-day', date: '2026-12-13', tokens: [t(100e6)], split: { Ведучий: 60, Вимоги: 30, Процеси: 10 } },
      { kind: 'lead-day', date: '2026-12-14', tokens: [t(50e6)] },
      { kind: 'pr', pr: 7, tokens: [t(40e6)], days: [{ date: '2026-12-13', ...t(40e6) }] },
    ];
    const s = L.journalSessions(recs, '2026-12-12', cost, until);
    const merged = [{ number: 7, merged_at: '2026-12-13T10:00:00Z', cat: 'dev', spFact: 3 }];
    const [d13, d14] = L.splitDays(L.spreadDays(s, until), merged, new Map([[7, 40]]), 0.5);
    assert.deepEqual([d13.total, d13.lead, d13.req, d13.proc, d13.dev, d13.fix], [140, 60, 30, 10, 40, 0]);
    assert.equal(L.CATS.reduce((a, c) => a + d13[c], 0), d13.total);
    assert.equal(d13.own, 0);
    assert.deepEqual([d14.total, d14.lead, d14.req], [50, 50, 0], 'a lead day without split (before 2026-12-11) is all coordination');
  });
  it('an owner session goes to the categories of its split and is counted in «own», not as a category of its own', () => {
    const o = L.otherSessions([{ kind: 'owner-session', date: '2026-12-13', source: 'cloud', session: 'a', usd: 20, split: { Розробка: 50, Дефекти: 25, Ведучий: 25 } }], until);
    const [d] = L.splitDays(L.spreadDays(o, until), [], new Map(), 0.5);
    assert.deepEqual([d.total, d.own, d.dev, d.fix, d.lead, d.req], [20, 20, 10, 5, 5, 0]);
    assert.equal(d.mixByCount, false, 'nothing is left to split by PR count');
  });
  it('a «зміна обсягу» PR’s cost and SP are «Вимоги»', () => {
    const lead = { name: 'x', start: new Date('2026-12-13T00:00:00Z'), end: new Date('2026-12-13T23:59:00Z'), usd: 100, tok: 1, leadShare: 0.2 };
    const merged = [{ number: 1, merged_at: '2026-12-13T09:00:00Z', cat: 'req', spFact: 2 }, { number: 2, merged_at: '2026-12-13T10:00:00Z', cat: 'dev', spFact: 3 }];
    const [d] = L.splitDays(L.spreadDays([lead], until), merged, new Map([[1, 20], [2, 60]]), 0.2);
    assert.deepEqual([d.req, d.dev, d.lead, d.prs.req, d.spF.req, d.sp], [20, 60, 20, 1, 2, 5]);
  });
  it('state.mjs reads the journal through the corrections and publishes the owner sessions’ share; the page shows «Вимоги», not «Інші сесії»', () => {
    const SRC = read('tools/progress-dashboard/state.mjs');
    assert.match(SRC, /const journal = applyCorrections\(/u);
    assert.match(SRC, /own: split\.reduce/u);
    assert.match(page, /\["req", "Вимоги", /u);
    assert.doesNotMatch(page, /\["other", "Інші сесії"/u);
    assert.match(page, /id="catnote"/u);
    assert.match(page, /лише координація ведучого/u);
  });
});

// owner, 2026-12-16: «хочу розуміти алокацію витрат ведучого, на що саме прийшли ці ресурси»
describe('what the lead’s coordination went to (spend.coord)', () => {
  const split = [{ day: '2026-12-11', lead: 100 }, { day: '2026-12-12', lead: 60 }, { day: '2026-12-13', lead: 40 }, { day: '2026-12-16', lead: 50 }];
  const cat = (k) => ({ '#1': 'dev', '#2': 'proc', '#3': 'fix' })[k] ?? null;
  const WAKES = ['старий коментар', `## Ходи ведучого, 2026-12-11 – 2026-12-12 (\`wakes\`)

| PR | Ходів ведучого | Звіт агента | Workflow | Фонова команда | GitHub | Злиття | Власник | Платформа | Сер. контекст ходу, тис. |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| #1 | 3 | 2 | 0 | 1 | 0 | 0 | 0 | 0 | 100 |
| #9 | 1 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 100 |
| — | 2 | 0 | 0 | 0 | 0 | 0 | 1 | 1 | 1 000 |
| **Разом** | 6 | 2 | 0 | 1 | 1 | 0 | 1 | 1 | 400 |`, 'пізніший коментар без таблиці'];
  it('parseWakes reads the latest table: rows by PR or «—», the total row and malformed rows left out', () => {
    const w = L.parseWakes(WAKES);
    assert.deepEqual([w.from, w.to, w.rows.map((r) => r.pr)], ['2026-12-11', '2026-12-12', ['#1', '#9', '—']]);
    assert.deepEqual(w.rows[2], { pr: '—', turns: 2, causes: { agent: 0, workflow: 0, background: 0, github: 0, merge: 0, owner: 1, platform: 1 }, ctx: 1000 });
    assert.equal(L.parseWakes(['нічого']), null);
    assert.equal(L.parseWakes(['## Ходи ведучого, 2026-12-11 – 2026-12-12\n| #1 | x | 1 |']), null);
  });
  it('estimate: turns × context over the «Ведучий» dollars of the table’s days; an unknown PR is «misc»', () => {
    const c = L.leadCoord([], split, cat, L.parseWakes(WAKES));
    // weights: #1 300, #9 100, — 2000 of 2400; $160 (11 + 12 Dec)
    assert.deepEqual([c.src, c.from, c.to, c.days, c.usd], ['estimate', '2026-12-11', '2026-12-12', 2, 160]);
    assert.deepEqual(c.kind, { dev: 20, req: 0, proc: 0, fix: 0, misc: 6.7, none: 133.3 });
    // causes: agent 200, background 100, github 100, owner 1000, platform 1000 of 2400
    assert.deepEqual(c.cause, { agent: 13.3, workflow: 0, background: 6.7, github: 6.7, merge: 0, owner: 66.7, platform: 66.7 });
    assert.deepEqual(c.top, [{ pr: '#1', cat: 'dev', usd: 20 }, { pr: '#9', cat: 'misc', usd: 6.7 }]);
  });
  it('records win over the estimate: each day’s «Ведучий» dollars shared out by its coord; a day without «Ведучий» or coord is left out', () => {
    const recs = [
      { kind: 'lead-day', date: '2026-12-13', coord: { pr: { '#2': 500, '—': 500 }, cause: { github: 1000 } } },
      { kind: 'lead-day', date: '2026-12-16', coord: { pr: { '#3': 1000 }, cause: { agent: 600, merge: 400 } } },
      { kind: 'lead-day', date: '2026-12-12' },
      { kind: 'lead-day', date: '2026-12-20', coord: { pr: { '#1': 1000 }, cause: { agent: 1000 } } },
      { kind: 'lead-day', date: '2026-12-11', coord: { pr: { 'bad key': 1000 }, cause: { agent: 1000 } } },
    ];
    const c = L.leadCoord(recs, split, cat, L.parseWakes(WAKES));
    assert.deepEqual([c.src, c.from, c.to, c.days, c.usd], ['record', '2026-12-13', '2026-12-16', 2, 90]);
    assert.deepEqual(c.kind, { dev: 0, req: 0, proc: 20, fix: 50, misc: 0, none: 20 });
    assert.deepEqual(c.cause, { agent: 30, workflow: 0, background: 0, github: 40, merge: 20, owner: 0, platform: 0 });
    assert.equal(L.leadCoord([], split, cat, null), null, 'no records and no table: nothing to show');
  });
  it('state.mjs publishes spend.coord from the corrected journal, with the #180 table only while no record has coord', () => {
    const SRC = read('tools/progress-dashboard/state.mjs');
    assert.match(SRC, /spend\.coord = L\.leadCoord\(leadDays, split,/u);
    assert.match(SRC, /if \(!leadDays\.some\(\(r\) => r\.coord\)\)/u);
  });
});

// PRC-02 (owner, 2026-12-22, docs/decisions/log/2026-12-22-owner-holiday-usage.md): the holiday promotion (use counts
// half toward the limit) and the off-schedule reset of the weekly limit.
describe('PRC-02 (owner, 2026-12-22): holiday promotion and off-schedule reset in the limit statistics', () => {
  const H = 3600e3, D = 24 * H;
  const t = (s) => Date.parse(s);
  const P = L.limitPeriods({
    promotions: [{ from: '2026-12-21T19:00:00Z', to: '2027-01-04T00:00:00Z', factor: 0.5, name: 'Акція', source: 'https://example.test/promo' }],
    resets: [{ at: '2026-12-21T20:37:00Z', manual: true, approx: true, note: 'поза графіком' }],
  });
  const promos = P.promotions;
  const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-6, `${msg ?? ''} ${a} ≠ ${b}`);

  it('the data file in the repository has the right shape', () => {
    const real = L.limitPeriods(JSON.parse(read('tools/progress-dashboard/limit-periods.json')));
    assert.equal(real.promotions[0].from, t('2026-12-21T19:00:00Z'));
    assert.equal(real.promotions[0].to, t('2027-01-04T00:00:00Z'));
    assert.equal(real.promotions[0].factor, 0.5);
    assert.equal(real.resets[0].at, t('2026-12-21T20:37:00Z'));
    assert.deepEqual([real.resets[0].manual, real.resets[0].approx], [true, true]);
  });
  it('a wrong shape is refused', () => {
    const ok = { from: '2026-12-21T19:00:00Z', to: '2027-01-04T00:00:00Z', factor: 0.5, name: 'n', source: 's' };
    for (const bad of [null, {}, { promotions: [{ ...ok, to: ok.from }], resets: [] }, { promotions: [{ ...ok, factor: 0 }], resets: [] },
      { promotions: [{ ...ok, factor: 2 }], resets: [] }, { promotions: [{ ...ok, from: '2026-12-21' }], resets: [] },
      { promotions: [{ ...ok, name: '' }], resets: [] }, { promotions: [ok, ok], resets: [] }, { promotions: [], resets: [{ at: 'soon', note: 'n' }] }]) {
      assert.throws(() => L.limitPeriods(bad), /limit-periods\.json/);
    }
  });
  it('time toward the limit: before, across the start, during, across the end, after the promotion', () => {
    near(L.limitMs(t('2026-12-20T00:00:00Z'), t('2026-12-20T10:00:00Z'), promos), 10 * H, 'before');
    near(L.limitMs(t('2026-12-21T17:00:00Z'), t('2026-12-21T21:00:00Z'), promos), 3 * H, 'across the start');
    near(L.limitMs(t('2026-12-25T00:00:00Z'), t('2026-12-25T10:00:00Z'), promos), 5 * H, 'during');
    near(L.limitMs(t('2027-01-03T22:00:00Z'), t('2027-01-04T02:00:00Z'), promos), 3 * H, 'across the end');
    near(L.limitMs(t('2027-01-05T00:00:00Z'), t('2027-01-05T10:00:00Z'), promos), 10 * H, 'after');
  });
  it('real dollars stay, dollars to the limit are weighted by the hour', () => {
    const s = [{ start: new Date('2026-12-21T17:00:00Z'), end: new Date('2026-12-21T21:00:00Z'), usd: 80 }];
    const a = t('2026-12-21T00:00:00Z'), b = t('2026-12-22T00:00:00Z');
    near(L.usdBetween(s, a, b), 80);
    near(L.usdBetween(s, a, b, promos), 60);
  });
  it('the capacity counts weighted dollars and leaves out a reading whose window starts at the off-schedule reset', () => {
    const sessions = [{ start: new Date('2026-12-17T02:00:00Z'), end: new Date('2026-12-24T02:00:00Z'), usd: 168 }];
    const read1 = (at, pct) => ({ at, weeklyUsedPct: pct, resetAt: '2026-12-24T02:00:00Z' });
    // before the reset: from the scheduled one, 17 Dec 02:00 → 21 Dec 19:00 (113 h at $1) + 1 h at half
    near(L.limitCapacity(sessions, [read1('2026-12-21T20:00:00Z', 50)], P), 227);
    assert.equal(L.limitCapacity(sessions, [read1('2026-12-22T06:30:00Z', 30)], P), null);
    near(L.limitCapacity(sessions, [read1('2026-12-21T20:00:00Z', 50), read1('2026-12-22T06:30:00Z', 30)], P), 227);
    near(L.limitCapacity(sessions, [read1('2026-12-19T02:00:00Z', 24)], P), 200, 'a week before the promotion is unchanged');
  });
  it('the readings really used for the capacity, and how many the off-schedule reset left out', () => {
    const sessions = [{ start: new Date('2026-12-17T02:00:00Z'), end: new Date('2026-12-24T02:00:00Z'), usd: 168 }];
    const read1 = (at, pct) => ({ at, weeklyUsedPct: pct, resetAt: '2026-12-24T02:00:00Z' });
    const r = L.capacityReadings(sessions, [read1('2026-12-21T20:00:00Z', 50), read1('2026-12-22T06:30:00Z', 30), read1('2026-12-22T12:02:00Z', 71), read1('2026-12-19T02:00:00Z', 5)], P);
    assert.deepEqual([r.values.length, r.skipped], [1, 2]);
  });
  it('the latest ended promotion, for the page’s «чому»', () => {
    assert.equal(L.endedPromo(promos, t('2027-01-03T23:59:00Z')), null);
    assert.deepEqual(L.endedPromo(promos, t('2027-01-08T00:00:00Z')), { from: '2026-12-21T19:00:00.000Z', to: '2027-01-04T00:00:00.000Z' });
    assert.match(read('tools/progress-dashboard/state.mjs'), /lastPromoEnd: L\.endedPromo\(promos, \+now\)/u);
  });
  it('the window starts at the later of the scheduled and the off-schedule reset', () => {
    const scheduled = t('2026-12-17T02:00:00Z');
    assert.deepEqual(L.windowStart(scheduled, t('2026-12-22T06:30:00Z'), P.resets), { start: t('2026-12-21T20:37:00Z'), extra: t('2026-12-21T20:37:00Z') });
    assert.deepEqual(L.windowStart(scheduled, t('2026-12-21T12:00:00Z'), P.resets), { start: scheduled, extra: null }, 'not yet');
    assert.deepEqual(L.windowStart(t('2026-12-24T02:00:00Z'), t('2026-12-25T00:00:00Z'), P.resets), { start: t('2026-12-24T02:00:00Z'), extra: null }, 'next week');
  });
  it('the pace is in real dollars a day: the reading and the record ÷ days to the limit, the previous week ÷ 7', () => {
    const start = t('2026-12-21T20:37:00Z');
    const base = { cap: 1000, pct: 30, readAt: new Date(start + D).toISOString(), lastReset: start, usedRec: 100, recTo: start + D, prevWeekUsd: 700, promos };
    near(L.limitPace(base).perDay, 600, '$300 to the limit in a day of the promotion is $600 of work');
    near(L.limitPace({ ...base, readAt: new Date(start - H).toISOString() }).perDay, 200, 'record');
    near(L.limitPace({ ...base, readAt: new Date(start - H).toISOString(), usedRec: 0 }).perDay, 100, 'previous week, real');
  });
  it('a reading from before the off-schedule reset is used neither in the pace nor in the estimate', () => {
    const start = t('2026-12-21T20:37:00Z'), now = start + D;
    const readAt = '2026-12-21T10:00:00Z';
    assert.equal(L.limitPace({ cap: 1000, pct: 95, readAt, lastReset: start, usedRec: 0, recTo: start, prevWeekUsd: 700, promos }).from, 'prevWeek');
    near(L.usedEstimate({ cap: 1000, pct: 95, readAt, lastReset: start, usedRec: 0, rate: 100 / D, now, recTo: start, promos }), 50);
  });
  it('the estimate adds the pace × time toward the limit', () => {
    const start = t('2026-12-21T20:37:00Z'), now = start + 2 * D;
    near(L.usedEstimate({ cap: 1000, pct: 30, readAt: new Date(start + D).toISOString(), lastReset: start, usedRec: 0, rate: 100 / D, now, recTo: start, promos }), 350);
  });
  it('a reading of 30 % after the off-schedule reset gives an estimate of at least 30 %, not the old week’s 125 %', () => {
    // the old week spent 1.25 of the capacity before the reset
    const sessions = [{ start: new Date('2026-12-17T02:00:00Z'), end: new Date('2026-12-21T19:00:00Z'), usd: 2500 }];
    const now = t('2026-12-22T07:00:00Z'), { start } = L.windowStart(t('2026-12-17T02:00:00Z'), now, P.resets);
    const usedRec = L.usdBetween(sessions, start, now, promos);
    const est = L.usedEstimate({ cap: 2000, pct: 30, readAt: '2026-12-22T06:30:00Z', lastReset: start, usedRec, rate: 200 / D, now, recTo: now, promos });
    assert.ok(est / 2000 >= 0.3 && est / 2000 < 0.32, `${est / 2000}`);
  });
  it('after the reading of 71 % the estimate is at least 71 % and grows at the pace', () => {
    const sessions = [{ start: new Date('2026-12-17T02:00:00Z'), end: new Date('2026-12-21T19:00:00Z'), usd: 2500 }];
    const { start } = L.windowStart(t('2026-12-17T02:00:00Z'), t('2026-12-22T12:02:00Z'), P.resets);
    const read = { cap: 2000, pct: 71, readAt: '2026-12-22T12:02:00Z', lastReset: start };
    const pace = L.limitPace({ ...read, usedRec: 0, recTo: start, prevWeekUsd: 0, promos });
    assert.equal(pace.from, 'reading');
    const at = (now) => L.usedEstimate({ ...read, usedRec: L.usdBetween(sessions, start, now, promos), rate: pace.perDay / D, now, recTo: now, promos }) / 2000;
    near(at(t('2026-12-22T12:02:00Z')), 0.71);
    const later = at(t('2026-12-22T18:02:00Z'));
    assert.ok(later > 0.71 && later < 1.25, `${later}`);
    near(later, 0.71 * (1 + 6 / L.limitMs(start, t('2026-12-22T12:02:00Z'), promos) * H * 0.5));
  });
  it('a drop of the percentage in the middle of a week, without a promotion, starts from the new window', () => {
    const scheduled = t('2026-12-10T02:00:00Z'), now = scheduled + 3 * D;
    const resets = [{ at: scheduled + 2 * D, note: 'n' }];
    const { start } = L.windowStart(scheduled, now, resets);
    const sessions = [{ start: new Date(scheduled), end: new Date(now), usd: 300 }];
    near(L.usedEstimate({ cap: 1000, pct: 5, readAt: new Date(now).toISOString(), lastReset: start, usedRec: L.usdBetween(sessions, start, now), rate: 0, now, recTo: now }), 100);
  });
  it('the end of the limit is solved through the end of the promotion', () => {
    const now = t('2027-01-03T00:00:00Z'), rate = 100 / D;
    near(L.exhaustTime({ now, left: 25, rate, promos }), now + 0.5 * D, 'during');
    near(L.exhaustTime({ now, left: 150, rate, promos }), now + 2 * D, 'across the end: a day at half, then a day in full');
    near(L.exhaustTime({ now: t('2027-01-05T00:00:00Z'), left: 100, rate, promos }), t('2027-01-06T00:00:00Z'), 'after');
    near(L.exhaustTime({ now: t('2026-12-20T19:00:00Z'), left: 150, rate, promos }), t('2026-12-22T19:00:00Z'), 'before the start');
    assert.equal(L.exhaustTime({ now, left: 10, rate: 0, promos }), null);
  });
  it('a week under the promotion holds more real dollars; after it the forecast is as usual', () => {
    const items = [{ key: 'a', sp: 150 }, { key: 'b', sp: 200 }, { key: 'c', sp: 300 }];
    const nextReset = t('2026-12-24T02:00:00Z');
    const arg = { cap: 100, left: 50, price: 1, lo: 1, hi: 1, nextReset, now: t('2026-12-22T02:00:00Z') };
    const fc = L.limitForecast(items, { ...arg, promos });
    // this week: $50 to the limit = $100 real; the next week holds $200; the week of 31 Dec: 96 h of 168 at half
    const last = 100 / (1 - 0.5 * (94 / 168)); // 31 Dec 02:00 → 4 Jan 00:00 = 94 h
    const eta = (n) => new Date(nextReset + n * 7 * D).getTime();
    assert.equal(fc[0].eta.mid, eta(1), '$150: $100 now, $50 of the next week');
    assert.equal(fc[1].eta.mid, eta(2), '$350 = 100 + 200 + 50');
    assert.equal(fc[2].eta.mid, eta(Math.ceil(1 + (650 - 100 - 200 - last) / 100) + 1), 'then normal weeks');
    const plain = L.limitForecast(items, arg);
    assert.equal(plain[2].eta.mid, eta(6));
    assert.ok(fc[2].eta.mid < plain[2].eta.mid);
  });
  it('without a promotion and a reset every number is as before', () => {
    const start = t('2026-12-10T02:00:00Z'), now = start + 2.3 * D;
    const none = L.NO_PERIODS.promotions;
    assert.equal(L.limitMs(start, now, none), now - start);
    const sessions = [{ start: new Date(start - D), end: new Date(now), usd: 977.3 }];
    assert.equal(L.usdBetween(sessions, start, now, none), L.usdBetween(sessions, start, now));
    const pace = { cap: 1518, pct: 63, readAt: new Date(now - H).toISOString(), lastReset: start, usedRec: 500, recTo: now, prevWeekUsd: 1500 };
    assert.equal(L.limitPace(pace).perDay, (1518 * 63) / 100 / ((now - H - start) / D));
    assert.equal(L.exhaustTime({ now, left: 321.7, rate: 3 / H, promos: none }), now + 321.7 / (3 / H));
    const fc = L.limitForecast([{ key: 'a', sp: 310 }], { cap: 100, left: 40, price: 1, lo: 1, hi: 1, nextReset: start + 7 * D, now });
    assert.equal(fc[0].eta.weeks, 3.1);
    assert.equal(fc[0].eta.mid, start + 7 * D + Math.ceil((310 - 40) / 100) * 7 * D);
  });
  it('the promotion box: real and to-the-limit dollars of the window; null when the promotion does not touch it', () => {
    const sessions = [{ start: new Date('2026-12-22T00:00:00Z'), end: new Date('2026-12-22T04:00:00Z'), usd: 40 }];
    const arg = { sessions, promos, start: t('2026-12-21T20:37:00Z'), end: t('2026-12-24T02:00:00Z'), now: t('2026-12-22T07:00:00Z'), recTo: t('2026-12-22T07:00:00Z') };
    const box = L.promoBox(arg);
    assert.deepEqual([box.active, box.usdReal, box.usdLimit, box.factor, box.to], [true, 40, 20, 0.5, '2027-01-04T00:00:00.000Z']);
    assert.equal(L.promoBox({ ...arg, start: t('2027-01-07T02:00:00Z'), end: t('2027-01-14T02:00:00Z') }), null);
    assert.equal(L.promoBox({ ...arg, now: t('2027-01-04T01:00:00Z'), end: t('2027-01-07T02:00:00Z'), start: t('2026-12-31T02:00:00Z') }).active, false);
  });
  it('state.mjs reads the periods file and passes it to every limit calculation', () => {
    const S = read('tools/progress-dashboard/state.mjs');
    for (const re of [/limitPeriods\(JSON\.parse\(R\('tools\/progress-dashboard\/limit-periods\.json'\)\)\)/, /limitCapacity\(sessions, [^;]*periods\)/,
      /usedEstimate\(\{[^}]*promos \}\)/, /exhaustTime\(\{[^}]*promos \}\)/, /limitForecast\([^;]*promos \}\)/]) assert.match(S, re);
  });
});

describe('leading of threads and research (owner, 2026-12-26)', () => {
  const t = (n, model = 'opus') => ({ model, input: n, cacheWrite: 0, cacheRead: 0, output: 0 });
  const cost = (x) => (x.model === 'unknown' ? null : x.input / 1e6);
  const row = (day, over = {}) => ({ day, total: 100, lead: 0, sp: 10, priced: true, ...over });
  const research = (usd, from, to, inSessions = true) => ({ kind: 'research', date: '2026-12-26', from, to, usd, estimated: 'after', inSessions });
  it('after the last lead-day only measured leading counts: no average estimate, «noLead» when none', () => {
    const v = (over = {}) => ({ usd: 100, tok: 1, gap: false, gaps: 0, lead: 0, unk: 100, own: 0, fixed: {}, notes: new Set(), ...over });
    const days = new Map([['2026-12-19', v()], ['2026-12-20', v()], ['2026-12-21', v()], ['2026-12-22', v({ lead: 5, unk: 0 })], ['2026-12-23', v({ unk: 10 })]]);
    const split = L.splitDays(days, [], new Map(), 0.4, { until: '2026-12-19', usd: new Map([['2026-12-21', 30], ['2026-12-23', 30]]) });
    assert.deepEqual(split.map((d) => [d.lead, Boolean(d.noLead), d.total]), [[40, false, 100], [0, true, 100], [30, false, 100], [5, false, 100], [10, false, 100]]);
    assert.equal(split[1].dev, 100);
  });
  it('a $0 day with no lead record does not say the agents did not work', () => {
    const days = ['01', '02', '03', '04', '05'].map((n) => ({ day: `2026-12-${n}`, total: n === '04' ? 0 : 300, lead: 0, prs: {}, notes: [], noLead: n === '04' }));
    assert.doesNotMatch(L.explainSpikes(days)[3].why, /агенти не працювали \(/);
  });
  it('tokens of a model without a price make the day a gap, not $0', () => {
    const s = L.journalSessions([{ kind: 'lead-day', date: '2026-12-21', tokens: [t(5e6, 'unknown')] }, { kind: 'lead-day', date: '2026-12-22', tokens: [t(2e6), t(0, 'unknown')] }], '2026-12-19', cost, new Date('2026-12-26T00:00:00Z'));
    assert.deepEqual(s.map((x) => x.usd), [null, 2]);
  });
  const split = [row('2026-12-19', { total: 999 }), row('2026-12-20', { noLead: true }), row('2026-12-21'), row('2026-12-22', { priced: false, total: 999 })];
  it('two prices over the research period: research inside the sums is taken out of «without», not added to «with»', () => {
    const p = L.researchPrices([research(50, '2026-12-20', '2026-12-21'), research(30, '2026-12-21', '2026-12-22')], split);
    assert.deepEqual([p.from, p.to, p.usd, p.sp, p.recorded, p.without, p.with, p.days, p.pricedDays, p.noLeadDays], ['2026-12-20', '2026-12-22', 80, 20, 200, 6, 10, 3, 2, 1]);
  });
  it('research that is not in the sums is added to «with» only', () => {
    const p = L.researchPrices([research(50, '2026-12-20', '2026-12-21'), research(40, '2026-12-21', '2026-12-22', false)], split);
    assert.deepEqual([p.without, p.with, p.usd], [7.5, 12, 90]);
  });
  it('a price that cannot be computed is null, never $0 and never below zero', () => {
    assert.equal(L.researchPrices([], []), null);
    const none = L.researchPrices([research(1, '2026-12-01', '2026-12-02')], []);
    assert.deepEqual([none.without, none.with], [null, null]);
    for (const usd of [200, 250]) {
      const p = L.researchPrices([research(usd, '2026-12-20', '2026-12-22')], split);
      assert.deepEqual([p.without, p.with], [null, 10], String(usd));
    }
  });
});

describe('agents without a PR are not leading (owner, 2026-12-26)', () => {
  it('leadView keeps `other` apart and journalSessions leaves it out of the lead share', async () => {
    const { leadView } = await import('../../token-report/records.mjs');
    const t = (n) => ({ model: 'opus', input: n, cacheWrite: 0, cacheRead: 0, output: 0 });
    const view = leadView([{ kind: 'thread-lead', date: '2026-12-27', tokens: [t(1e6)], other: [t(3e6)] }]);
    const [s] = L.journalSessions(view, '2026-12-19', (x) => x.input / 1e6, new Date('2026-12-28T00:00:00Z'));
    assert.deepEqual([s.usd, s.leadShare, s.fixed.lead], [4, 0.25, 0.25]);
  });
});
