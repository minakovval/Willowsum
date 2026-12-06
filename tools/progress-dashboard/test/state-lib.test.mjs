// PRC-02 (owner, 2026-12-06, docs/decisions/log/2026-12-06-owner-dashboard-redesign.md): the state.json rules of the
// redesigned owner dashboard, on synthetic fixtures.
import assert from 'node:assert/strict';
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
    assert.deepEqual(q.options[0].cons, ['мало даних']);
    assert.equal(q.options[0].mitigation, 'підпис');
    assert.deepEqual(q.options[1].cons, ['сезонність']);
  });
  it('reads options from the «Варіанти» column, «(рек.)» marking the recommendation', () => {
    assert.deepEqual(qs[2].options.map((o) => o.text), ['сторонній сервіс', 'власний збір']);
    assert.equal(qs[2].rec, 'б');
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
    assert.ok(real.length > 0);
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
});

describe('the page', () => {
  const PAGE = read('tools/progress-dashboard/owner.html');
  it('reads state.json, says «немає даних» without it and links the previous page', () => {
    assert.match(PAGE, /fetch\("state\.json"/);
    assert.match(PAGE, /немає даних/);
    assert.match(PAGE, /href="legacy\.html"/);
  });
  it('escapes every text from the data and links only to GitHub or within the page', () => {
    assert.match(PAGE, /const esc = /);
    assert.doesNotMatch(PAGE, /<a href="\$\{GH\}\/issues\/\$\{s\.issue\.slice\(1\)\}">/, 'risk rows: the issue number goes through esc()');
    assert.doesNotMatch(PAGE, /k\.defects\.replace\([^)]*\) \+/, 'risk rows: the defects line goes through esc()');
    // security review N2: values the generator builds to a fixed pattern are escaped too, so a change there cannot inject markup
    assert.doesNotMatch(PAGE, /<span>\$\{w\.name\}<\/span>|href="#\$\{id\}"|<b>\$\{c\.limitPct\}%|\$\{q\.type\} · /);
    assert.match(PAGE, /l\.href\.startsWith\("#"\) \|\| l\.href\.startsWith\("https:\/\/github\.com\/"\)/);
  });
  it('answers open a prefilled GitHub issue; nothing is sent by the page itself', () => {
    assert.match(PAGE, /issues\/new\?\$\{new URLSearchParams\(\{ title, body, labels: "owner-answer" \}\)\}/);
    assert.doesNotMatch(PAGE, /method: "POST"|XMLHttpRequest|sendBeacon/);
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
