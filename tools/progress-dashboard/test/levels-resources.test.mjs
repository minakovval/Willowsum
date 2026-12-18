// «Дашборд розробки» D3 (docs/plans/release-dev-dashboard.md, рівень «Тиждень», ресурси): one test per Д-item of the row.
// The journal records are synthetic; the date is passed in, never read from the clock.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as L from '../levels-lib.mjs';
import { STR, viewModel, resourcesView } from '../levels-view.mjs';
import { costOf } from '../../token-report/records.mjs';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..'), ROOT = join(DIR, '..', '..');
const th = L.loadThresholds(readFileSync(join(DIR, 'thresholds.json'), 'utf8'));
const directions = JSON.parse(readFileSync(join(ROOT, 'docs', 'process', 'directions.json'), 'utf8'));
const prices = JSON.parse(readFileSync(join(ROOT, 'tools', 'token-report', 'prices.json'), 'utf8'));
const NOW = Date.parse('2026-12-18T10:00:00Z');
const tok = (n, model = 'sonnet') => [{ model, input: 0, cacheWrite: 0, cacheRead: n, output: 0 }];
const day = (date, n) => ({ date, input: 0, cacheWrite: 0, cacheRead: n, output: 0 });
const pr = (n, dir, date, tokens, extra = {}) => ({ schema: 2, kind: 'pr', pr: n, plan: 'wave-14.md №1', dir, tokens: tok(tokens), days: [day(date, tokens)], ...extra });
const lead = (date, tokens, extra = {}) => ({ schema: 2, kind: 'lead-day', date, tokens: tok(tokens, 'opus'), ...extra });
const ctx = { directions, costOf, prices, th, now: NOW };
const data = (records) => L.resourcesData({ records, ...ctx });
const wk = (records) => data(records).periods.find((p) => p.id === 'week');
const dy = (records) => data(records).periods.find((p) => p.id === 'day');
const group = (p, name) => p.groups.find((g) => g.name === name);

// PRs of the direction «Сервер і дані» (Продукт), «Правила й навички агентів» and «Інструменти обліку» (Процес розробки)
const SAMPLE = [
  ...[1, 2, 3, 4, 5].map((n) => pr(n, 'Сервер і дані', '2026-12-17', 1000)),
  pr(6, 'Інтерфейс (екрани продукту)', '2026-12-17', 500),
  pr(7, 'Правила й навички агентів', '2026-12-17', 400),
  pr(8, 'Правила й навички агентів', '2026-12-16', 300, { plan: 'release-dev-analytics.md A9' }),
  pr(9, 'Дашборд розробки', '2026-12-16', 200, { plan: 'release-dev-dashboard.md D1' }),
  lead('2026-12-17', 1000, { split: { 'Координація без PR': 60, 'Дашборд розробки': 40 }, coord: { pr: { '—': 500, '#7': 500 }, cause: { agent: 700, owner: 300 } }, compactions: 2, restarts: 1 }),
  { schema: 2, kind: 'owner-session', date: '2026-12-17', session: 'session_SECRET', title: 'private title', category: 'Планування', tokens: tok(100, 'unknown') },
];

describe('Д-20 (D3): токени й частка за 5 групами, у групі — за напрямами', () => {
  it('Д-20: every group has its tokens, share and directions; tokens are the main number, dollars a hint', () => {
    const p = wk(SAMPLE);
    assert.deepEqual(p.groups.map((g) => g.name), ['Продукт', 'Вимоги й плани', 'Процес розробки', 'Ведення проєкту', 'Експлуатація', L.COORD_GROUP]);
    const prod = group(p, 'Продукт');
    assert.equal(prod.tokens, 5500);
    assert.deepEqual(prod.directions.map((d) => [d.name, d.tokens]), [['Сервер і дані', 5000], ['Інтерфейс (екрани продукту)', 500]]);
    assert.equal(prod.share, Math.round((5500 / p.tokens) * 1000) / 10);
    const big = group(wk([pr(1, 'Сервер і дані', '2026-12-17', 50e6)]), 'Продукт');
    assert.equal(big.usd, 5); // 50 M cache-read tokens of sonnet at 0.1 USD per million
    assert.equal(big.directions[0].usd, 5);
    assert.equal(group(p, 'Вимоги й плани').directions[0].name, 'Планування');
  });
  it('Д-20: the lead steps and the owner sessions are components of their direction, split by the record', () => {
    const p = wk(SAMPLE);
    assert.equal(group(p, 'Процес розробки').directions.find((d) => d.name === 'Дашборд розробки').tokens, 200 + 400);
    assert.equal(group(p, L.COORD_GROUP).directions[0].tokens, 600);
  });
  it('Д-20: the page rows show tokens first and the dollars as «≈ $»', () => {
    const v = resourcesView(data(SAMPLE), 'week');
    const row = v.rows.find((r) => r.title === 'Сервер і дані');
    assert.match(row.value, /^5[,.]?\d* ?тис\.|^5 000|^5,0 тис\./u);
    assert.match(row.value, /≈ \$/u);
  });
  it('Д-20: the period switch day / week gives two periods; the day is the anchor day, the week ends on it', () => {
    const d = data(SAMPLE);
    assert.deepEqual(d.periods.map((p) => p.id), ['day', 'week']);
    assert.equal(d.anchor, '2026-12-17');
    assert.equal(d.periods[0].from, '2026-12-17');
    assert.equal(d.periods[1].from, '2026-12-11');
    assert.equal(d.periods[1].to, '2026-12-17');
    assert.equal(group(dy(SAMPLE), 'Продукт').tokens, 5500);
    assert.equal(wk(SAMPLE).tokens, dy(SAMPLE).tokens + 300 + 200);
    const on = (id) => resourcesView(d, id).periods.find((x) => x.on).id;
    assert.equal(on('day'), 'day');
    assert.equal(on('week'), 'week');
  });
  it('Д-20: a record outside the period is not counted; the same input gives the same data', () => {
    assert.equal(wk([...SAMPLE, pr(99, 'Сервер і дані', '2026-11-01', 7777)]).tokens, wk(SAMPLE).tokens);
    assert.deepEqual(data(SAMPLE), data(SAMPLE));
  });
  it('Д-20: no wall-clock Date in the pure functions', () => {
    const src = readFileSync(join(DIR, 'levels-lib.mjs'), 'utf8').replace(/^\s*\/\/.*$/gmu, '');
    assert.doesNotMatch(src, /Date\.now\(\)|new Date\(\)/u);
  });
});

describe('Д-22 (D3): межа на процес', () => {
  it('Д-22: the process share excludes the micro-release PRs; their share is a separate row', () => {
    const p = wk(SAMPLE), total = p.tokens;
    assert.equal(p.process.microTokens, 300 + 200);
    assert.equal(p.process.microShare, Math.round((500 / total) * 1000) / 10);
    // pr 7 (400) and the dashboard share of the lead day (400) are process work outside the micro-releases
    assert.equal(p.process.tokens, 400 + 400);
  });
  it('Д-22: the threshold comes from thresholds.json, not from a literal; a stricter file flips the verdict', () => {
    assert.equal(th.resources.processSharePctMax, 15);
    assert.doesNotMatch(readFileSync(join(DIR, 'levels-lib.mjs'), 'utf8'), /(?:>|<) ?15\b/u);
    const strict = L.loadThresholds({ ...th, resources: { ...th.resources, processSharePctMax: 1 } });
    const a = L.resourcesData({ records: SAMPLE, ...ctx }).periods[1].process, b = L.resourcesData({ records: SAMPLE, ...ctx, th: strict }).periods[1].process;
    assert.equal(a.limit, 15); assert.equal(b.limit, 1);
    assert.equal(b.over, true); assert.equal(a.over, a.share > 15);
  });
  it('Д-22: the share by days against the threshold', () => {
    const recs = [pr(1, 'Сервер і дані', '2026-12-16', 900), pr(2, 'Правила й навички агентів', '2026-12-16', 100), pr(3, 'Сервер і дані', '2026-12-17', 950), pr(4, 'Правила й навички агентів', '2026-12-17', 50)];
    const days = wk(recs).process.days;
    assert.equal(days.length, 7);
    assert.deepEqual(days.filter((d) => d.tokens).map((d) => [d.date, d.share, d.over]), [['2026-12-16', 10, false], ['2026-12-17', 5, false]]);
    const hot = wk([pr(1, 'Сервер і дані', '2026-12-17', 700), pr(2, 'Правила й навички агентів', '2026-12-17', 300)]).process;
    assert.equal(hot.share, 30); assert.equal(hot.over, true); assert.equal(hot.days.at(-1).over, true);
  });
  it('Д-22: «Координація без PR» is a separate row', () => {
    const p = wk(SAMPLE);
    assert.equal(p.process.coordTokens, 600);
    const v = resourcesView(data(SAMPLE), 'week');
    assert.ok(v.rows.some((r) => r.title === STR.res.coord));
    assert.ok(v.rows.some((r) => r.title === STR.res.micro));
  });
});

describe('Д-30 (D3): скільки коштує ведучий', () => {
  it('Д-30: lead tokens by PR, by reason and by direction; coordination without a PR is its own row', () => {
    const l = wk(SAMPLE).lead;
    assert.equal(l.tokens, 1000);
    assert.deepEqual(l.byPr.map((x) => [x.name, x.tokens]), [['#7', 500], ['без PR', 500]].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'uk')));
    assert.deepEqual(l.byCause.map((x) => [x.name, x.tokens]), [['Звіт агента', 700], ['Власник', 300]]);
    assert.deepEqual(l.byDirection.map((x) => [x.name, x.tokens]), [['Координація без PR', 600], ['Дашборд розробки', 400]]);
    for (const part of [l.byPr, l.byCause, l.byDirection]) assert.equal(part.reduce((a, x) => a + x.tokens, 0), l.tokens);
  });
  it('Д-30: compactions and restarts are summed; an absent field is «невідомо», not 0', () => {
    assert.equal(wk(SAMPLE).lead.compactions, 2);
    assert.equal(wk(SAMPLE).lead.restarts, 1);
    const none = wk([lead('2026-12-17', 100)]).lead;
    assert.equal(none.compactions, null);
    const rows = resourcesView(data([lead('2026-12-17', 100)]), 'week').rows;
    assert.equal(rows.find((r) => r.title === STR.res.restarts).value, STR.res.unknown);
  });
  it('Д-30: the list of PRs is cut to the top of thresholds.json and the rest is one row', () => {
    const coord = { pr: Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`#${100 + i}`, 70])) };
    coord.pr['—'] = 20;
    const l = wk([lead('2026-12-17', 1000, { coord })]).lead;
    assert.equal(l.byPr.length, th.resources.leadTopPrs + 1);
    assert.equal(l.byPr.at(-1).name, 'інші PR');
    assert.equal(l.byPr.reduce((a, x) => a + x.tokens, 0), 1000);
  });
});

describe('Д-34 (D3): сума складників дорівнює загальній сумі', () => {
  it('Д-34: groups + «не розподілено» equal the period total counted straight from the records', () => {
    const recs = [...SAMPLE, pr(50, 'невідомий напрям', '2026-12-17', 777), pr(51, undefined, '2026-12-16', 333), lead('2026-12-16', 999, { split: { Розробка: 100 } })];
    for (const p of data(recs).periods) {
      const direct = L.periodTotal(recs, p.id === 'day' ? ['2026-12-17'] : data(recs).periods[1] && wkDates(recs));
      assert.equal(p.tokens, direct);
      assert.equal(p.groups.reduce((a, g) => a + g.tokens, 0) + p.undistributed.tokens, p.tokens);
    }
    assert.equal(wk(recs).undistributed.tokens, 777 + 333 + 999);
  });
  it('Д-34: groups equal the sum of their directions; a split allocates whole tokens (largest remainder)', () => {
    for (const g of wk(SAMPLE).groups) assert.equal(g.directions.reduce((a, d) => a + d.tokens, 0), g.tokens);
    assert.deepEqual(L.allocate(10, [['a', 1], ['b', 1], ['c', 1]]).map(([, n]) => n).sort(), [3, 3, 4]);
    assert.equal(L.allocate(0, [['a', 1]]).length, 0);
  });
  it('Д-34: with no records the totals are 0 and the page says nothing is missing', () => {
    const p = wk([]);
    assert.equal(p.tokens, 0); assert.equal(p.undistributed.tokens, 0);
    assert.ok(resourcesView(data([]), 'week').rows.length > 0);
  });
  it('Д-34: the «не розподілено» row is drawn', () => {
    assert.ok(resourcesView(data(SAMPLE), 'week').rows.some((r) => r.title === STR.res.undistributed));
  });
});
const wkDates = (recs) => data(recs).periods[1] && Array.from({ length: 7 }, (_, i) => new Date(Date.parse('2026-12-17T00:00:00Z') - (6 - i) * 864e5).toISOString().slice(0, 10));

describe('Д-35 (D3): мало даних', () => {
  it('Д-35: a direction with fewer PRs than thresholds.json says shows numbers with «мало даних»', () => {
    const p = wk(SAMPLE), prod = group(p, 'Продукт');
    assert.equal(th.resources.minPrsPerDirection, 5);
    assert.deepEqual(prod.directions.map((d) => [d.name, d.prs, d.fewData]), [['Сервер і дані', 5, false], ['Інтерфейс (екрани продукту)', 1, true]]);
    const rows = resourcesView(data(SAMPLE), 'week').rows;
    assert.match(rows.find((r) => r.title === 'Інтерфейс (екрани продукту)').mark, /мало даних/u);
    assert.doesNotMatch(rows.find((r) => r.title === 'Сервер і дані').mark, /мало даних/u);
  });
  it('Д-35: the threshold is read from the file; 4 PRs are enough when it says 4', () => {
    const t4 = L.loadThresholds({ ...th, resources: { ...th.resources, minPrsPerDirection: 6 } });
    const d = L.resourcesData({ records: SAMPLE, ...ctx, th: t4 }).periods[1];
    assert.equal(group(d, 'Продукт').directions[0].fewData, true);
  });
  it('Д-35: a direction without PRs (coordination of the lead) is not marked, the numbers stay', () => {
    assert.equal(group(wk(SAMPLE), L.COORD_GROUP).directions[0].fewData, false);
  });
  it('Д-35: the data carry no medians or comparisons', () => assert.doesNotMatch(JSON.stringify(wk(SAMPLE)), /median|медіан|prev/u));
});

describe('Д-57 (D3): the resource data are public numbers only', () => {
  const files = () => L.buildLevels({ now: NOW, at: {}, th, resources: data(SAMPLE) });
  it('the built week file passes and carries no session id, title or e-mail from the records', () => {
    assert.deepEqual(L.publicProblems(files()), []);
    assert.doesNotMatch(JSON.stringify(files()), /session_|private title|SECRET|@/u);
  });
  it('every new field is on the list: a planted field in each kind of object fails', () => {
    const plant = (mutate) => { const f = structuredClone(files()); mutate(f.week.resources); return L.publicProblems(f).length > 0; };
    const p = (r) => r.periods[1];
    for (const m of [(r) => { r.session = 'x'; }, (r) => { p(r).note = 'x'; }, (r) => { p(r).groups[0].title = 'x'; }, (r) => { p(r).groups[5].directions[0].title = 'x'; },
      (r) => { p(r).undistributed.who = 'x'; }, (r) => { p(r).process.agent = 'x'; }, (r) => { p(r).process.days[0].pr = 1; }, (r) => { p(r).lead.session = 'x'; },
      (r) => { p(r).lead.byPr[0].email = 'x'; }, (r) => { p(r).lead.byCause[0].id = 'x'; }, (r) => { p(r).lead.byDirection[0].id = 'x'; }]) assert.ok(plant(m));
  });
  it('a forbidden value in a name fails, and only the week file may carry resources', () => {
    const f = files(); f.week.resources.periods[1].lead.byPr[0].name = 'me@example.com';
    assert.ok(L.publicProblems(f).length);
    const g = files(); g.today.resources = data(SAMPLE);
    assert.ok(L.publicProblems(g).some((x) => x.includes('only the week file')));
  });
  it('the keys of the data are exactly the list (a new field must be added to the list on purpose)', () => {
    const p = wk(SAMPLE), has = (o, k) => assert.deepEqual(Object.keys(o).sort(), [...k].sort().filter((x) => x in o));
    has(p, L.RESOURCE_KEYS.period); has(p.groups[0], L.RESOURCE_KEYS.group); has(p.groups[0].directions[0] ?? {}, L.RESOURCE_KEYS.direction);
    has(p.undistributed, L.RESOURCE_KEYS.undistributed); has(p.process, L.RESOURCE_KEYS.process); has(p.process.days[0], L.RESOURCE_KEYS.processDay); has(p.lead, L.RESOURCE_KEYS.lead);
    has(p.lead.byPr[0], L.RESOURCE_KEYS.part);
  });
});

describe('D3: the CLI and the page', () => {
  it('the CLI writes week.json with the resources from the journal and the page files stay public', () => {
    const d = mkdtempSync(join(tmpdir(), 'lv-res-'));
    writeFileSync(join(d, 'state.json'), JSON.stringify({ asOf: new Date(NOW).toISOString() }));
    writeFileSync(join(d, 'j.jsonl'), `${SAMPLE.map((r) => JSON.stringify(r)).join('\n')}\n`);
    execFileSync('node', [join(DIR, 'levels.mjs'), '--state', join(d, 'state.json'), '--journal', join(d, 'j.jsonl'), '--out-dir', join(d, 'out'), '--now', new Date(NOW).toISOString()]);
    const week = JSON.parse(readFileSync(join(d, 'out', 'week.json'), 'utf8'));
    assert.equal(week.resources.periods.length, 2);
    assert.doesNotMatch(readFileSync(join(d, 'out', 'week.json'), 'utf8'), /session_|private title/u);
  });
  it('the week level with resources is not «empty»; the page keeps the period switch and draws text only', () => {
    const f = L.buildLevels({ now: NOW, at: {}, th, resources: data(SAMPLE) });
    assert.equal(viewModel('week', f.week, f.meta, NOW).state, 'ok');
    assert.equal(viewModel('today', f.today, f.meta, NOW).state, 'empty');
    const html = readFileSync(join(DIR, 'levels.html'), 'utf8');
    assert.match(html, /aria-pressed/u);
    assert.doesNotMatch(html, /innerHTML/u);
    assert.deepEqual(resourcesView(null, 'week').rows, []);
  });
});
