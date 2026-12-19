// «Дашборд розробки» D6 (docs/plans/release-dev-dashboard.md): рівень «Розбір» — one test group per Д-item (Д-40…Д-47).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as L from '../levels-lib.mjs';
import { breakdownView, viewModel, resourcesView, filterOptions } from '../levels-view.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)), DIR = join(HERE, '..'), ROOT = join(DIR, '..', '..');
const raw = readFileSync(join(DIR, 'thresholds.json'), 'utf8');
const th = L.loadThresholds(raw), bth = L.loadBreakdownThresholds(raw);
const dirsFile = JSON.parse(readFileSync(join(ROOT, 'docs', 'process', 'directions.json'), 'utf8'));
const NOW = Date.parse('2026-12-18T12:00:00Z'), H = 36e5, DAY = 864e5;
const iso = (ms) => new Date(ms).toISOString();
const day = (n) => iso(NOW - n * DAY).slice(0, 10);
const tok = (role, o) => ({ role, model: 'sonnet', input: 0, cacheWrite: 0, cacheRead: 0, output: o });
const D1 = 'Сервер і дані', D2 = 'Дашборд розробки';

const prRec = (pr, o = {}) => ({ kind: 'pr', pr, at: iso(NOW - 2 * DAY), work: 'робота', dir: D1, dirLines: { [D1]: 800, [D2]: 200 }, diff: { test: 500, src: 400, doc: 100, generated: 0 },
  rounds: 2, ci: 30, dur: 300, round2: 'review', tokens: [tok('a', 30000), tok('r', 10000), tok('s', 5000), tok('f', 10000), tok('c', 5000)],
  days: [{ date: day(2), input: 0, cacheWrite: 0, cacheRead: 0, output: 60000 }], ...o });
const journal = [
  prRec(1), prRec(2, { work: 'дефект', dir: D2, dirLines: { [D2]: 100 }, rounds: 1, round2: undefined, tokens: [tok('a', 20000)], days: [{ date: day(1), input: 0, cacheWrite: 0, cacheRead: 0, output: 20000 }], dur: undefined, diff: { test: 10, src: 80, doc: 10, generated: 0 } }),
  prRec(3, { at: iso(NOW - 60 * DAY), days: [{ date: day(60), input: 0, cacheWrite: 0, cacheRead: 0, output: 5 }] }), // outside the period
  prRec(4, { dir: null, dirLines: undefined, diff: undefined, tokens: undefined, days: [{ date: day(1), input: 0, cacheWrite: 0, cacheRead: 0, output: 1 }], rounds: undefined, ci: undefined }), // gaps
  { kind: 'lead-day', date: day(1), tokens: [{ model: 'opus', input: 0, cacheWrite: 0, cacheRead: 0, output: 100000 }], split: { [D1]: 60, [D2]: 40 },
    coord: { pr: { '#1': 500, '—': 500 }, cause: { agent: 700, merge: 300 } }, compactions: 2, restarts: 1, waitMin: 45 },
  { kind: 'lead-day', date: day(2), tokens: [{ model: 'opus', input: 0, cacheWrite: 0, cacheRead: 0, output: 10 }] },
  { kind: 'owner-session', date: day(1), session: 'd809136f-d4eb-4608-a647-38f78601e26b', title: 'знайшов проблеми, пароль 12345', purpose: 'гілка main; #1, #2', category: 'Вимоги', split: { [D1]: 50, [D2]: 50 },
    tokens: [{ role: 'O', model: 'opus', input: 0, cacheWrite: 0, cacheRead: 0, output: 8000 }] },
];
const fact = (pr, o = {}) => ({ kind: 'gh-facts', pr, createdAt: iso(NOW - 2 * DAY - 3 * H), firstReviewAt: iso(NOW - 2 * DAY - H), mergedAt: iso(NOW - 2 * DAY + 5 * H), rounds: 2, syncs: 2, conflicts: 1, ciRuns: 3, ciMin: 25,
  remarks: { ready: 1, changes: 2, security: 1, inline: 0 }, ...o });
const facts = [fact(1), fact(2, { rounds: 1, mergedAt: iso(NOW - DAY + H) })];
const build = (j = journal, f = facts) => L.breakdownData({ now: NOW, th, bth, records: j, facts: f, dirsFile, history: [] });
const bd = build();
const st = (h) => L.parseHash(h, bth.listMax);

describe('Д-40: напрям', () => {
  it('Д-40: a direction holds its PRs, the steps of the lead and the sessions, tokens by role, time, quality and lines', () => {
    const d = bd.directions.find((x) => x.name === D1);
    assert.deepEqual(d.prs, [1]); assert.equal(d.prTokens, 48000); // 80 % of the 60 000 tokens of PR 1 (dirLines 800 : 200)
    assert.ok(d.leadTokens > 0 && d.sessionTokens > 0);
    assert.equal(d.tokens, d.prTokens + d.leadTokens + d.sessionTokens);
    assert.ok(d.roles.some((r) => r.role === 'a' && r.tokens > 0));
    assert.equal(d.durMedianMin, 300); assert.equal(d.secondRound, 1); assert.equal(d.reworkShare, 25); assert.equal(d.lines, 800);
  });
  it('Д-40: a direction without a duration or lines says null, not 0, and the page says «немає даних»', () => {
    const d = bd.directions.find((x) => x.name === D2);
    assert.equal(d.durMedianMin, null);
    const rows = breakdownView(bd, st('#review?view=directions&dir=' + encodeURIComponent(D2))).rows.map((r) => r.value).join('|');
    assert.match(rows, /немає даних/u);
  });
  it('Д-40: the period is the threshold `breakdown.periodDays`; a PR outside it is not listed', () => {
    assert.equal(bth.periodDays, 28); assert.ok(!bd.prs.some((p) => p.pr === 3));
  });
});

describe('Д-41: PR', () => {
  const p = bd.prs.find((x) => x.pr === 1);
  it('Д-41: the timeline holds creation, review and merge in order; syncs and conflicts are numbers', () => {
    assert.deepEqual(p.timeline.map((e) => e.kind), ['створено', 'перша рецензія', 'перший брифінг', 'злито']);
    assert.deepEqual([...p.timeline.map((e) => e.at)].sort(), p.timeline.map((e) => e.at));
    assert.ok(p.timeline.some((e) => e.kind === 'злито'));
    assert.equal(p.syncs, 2); assert.equal(p.conflicts, 1);
  });
  it('Д-41: runs by role carry tokens; the duration of a run is a gap (null) until a source exists', () => {
    assert.deepEqual(p.roles.map((r) => r.role), ['a', 'c', 'f', 'r', 's']);
    assert.ok(p.roles.every((r) => r.ms === null));
    assert.equal(breakdownView(bd, st('#review?view=pr&pr=1')).rows.filter((r) => r.title === 'автор')[0].value.includes('немає даних'), true);
  });
  it('Д-41: rounds and the reason, CI, size, direction and lines by direction', () => {
    assert.equal(p.rounds, 2); assert.equal(p.round2, 'review'); assert.equal(p.ciMin, 25); assert.equal(p.ciRuns, 3);
    assert.equal(p.lines, 1000); assert.equal(p.sp, L.actualSp(1000)); assert.deepEqual(p.dirLines, [{ name: D1, lines: 800 }, { name: D2, lines: 200 }]);
    assert.equal(p.dir, D1); assert.equal(p.group, 'Продукт');
  });
  it('Д-41: the link to the archive names only the entry; the security review has none (Q-076)', () => {
    assert.equal(p.archive, 1);
    assert.equal(p.roles.find((r) => r.role === 's').archive, false);
    assert.ok(p.roles.filter((r) => r.role !== 's').every((r) => r.archive));
    const rows = breakdownView(bd, st('#review?view=pr&pr=1')).rows;
    assert.ok(rows.some((r) => r.mark === 'архів журналів: запис pr-1'));
    assert.ok(rows.some((r) => /безпеки не архівується/u.test(r.mark ?? '')));
    assert.equal(JSON.stringify(bd).includes('log'), false);
  });
  it('Д-41: a PR with no tokens, diff or rounds shows gaps, not zeros', () => {
    const g = bd.prs.find((x) => x.pr === 4);
    assert.equal(g.tokens, null); assert.equal(g.roles, null); assert.equal(g.lines, null); assert.equal(g.sp, null); assert.equal(g.archive, null);
    assert.equal(g.rounds, null); assert.equal(g.secondRound, null); assert.equal(g.ciMin, null);
    assert.ok(breakdownView(bd, st('#review?view=pr&pr=4')).rows.some((r) => r.value.includes('немає даних') || r.title === 'немає даних'));
  });
});

describe('Д-42: день ведучого', () => {
  it('Д-42: steps by PR, by reason and by direction, compactions, restarts and waiting', () => {
    const d = bd.leadDays.find((x) => x.date === day(1));
    assert.deepEqual(d.byPr.map((x) => x.name).sort(), ['#1', '—']); assert.equal(d.byPr[0].share, 50);
    assert.deepEqual(d.byCause.map((x) => x.name), ['Звіт агента', 'Злиття']);
    assert.deepEqual(d.byDirection.map((x) => x.name), [D1, D2]);
    assert.equal(d.compactions, 2); assert.equal(d.restarts, 1); assert.equal(d.waitMin, 45);
  });
  it('Д-42: a day without coord, split or counts has gaps, shown as «немає даних»', () => {
    const d = bd.leadDays.find((x) => x.date === day(2));
    assert.equal(d.byPr, null); assert.equal(d.compactions, null); assert.equal(d.waitMin, null);
    const rows = breakdownView(bd, st(`#review?view=lead&day=${day(2)}`)).rows.map((r) => r.value).join('|');
    assert.match(rows, /немає даних/u); assert.doesNotMatch(rows, /(^|\| ?)0 хв/u);
  });
});

describe('Д-43: сесія', () => {
  it('Д-43: direction, tokens, a name and linked PRs; the id is a date and an ordinal, the title is not copied', () => {
    const s = bd.sessions[0];
    assert.equal(s.id, `${day(1)}-1`); assert.equal(s.tokens, 8000); assert.deepEqual(s.prs, [1, 2]); assert.equal(s.name, 'Вимоги');
    assert.deepEqual(s.directions.map((x) => x.share), [50, 50]);
    const t = JSON.stringify(bd); assert.ok(!t.includes('d809136f') && !t.includes('пароль') && !t.includes('проблеми'));
    const rows = breakdownView(bd, st('#review?view=session')).rows;
    assert.ok(rows.some((r) => r.link === L.buildHash({ level: 'review', view: 'prs', ids: [1, 2], period: 'all' })));
  });
});

describe('Д-44: перелік PR', () => {
  it('Д-44: sort by a column, the missing value last in both directions', () => {
    const by = (o) => L.filterPrs(bd.prs, o, bd.anchor).map((p) => p.pr);
    assert.deepEqual(by({ sort: 'tokens', order: 'desc' }).slice(0, 2), [1, 2]);
    assert.deepEqual(by({ sort: 'tokens', order: 'asc' }).slice(0, 2), [2, 1]);
    assert.equal(by({ sort: 'lines', order: 'asc' }).at(-1), 4); assert.equal(by({ sort: 'lines', order: 'desc' }).at(-1), 4);
  });
  it('Д-44: filter by period, group, direction, kind of work and a second round', () => {
    const by = (o) => L.filterPrs(bd.prs, o, bd.anchor).map((p) => p.pr).sort();
    assert.deepEqual(by({ period: 'week' }), [1, 2, 4]); assert.deepEqual(by({ dir: D2 }), [2]);
    assert.deepEqual(by({ work: 'дефект' }), [2]); assert.deepEqual(by({ round2: true }), [1]); assert.deepEqual(by({ group: 'Продукт' }), [1]);
    assert.deepEqual(by({ ids: [2] }), [2]);
    assert.deepEqual(by({ period: 'week', dir: 'Немає такого' }), []);
    assert.deepEqual(filterOptions(bd).work, ['дефект', 'робота']);
  });
  it('Д-44: no wall clock: the week is counted from the anchor of the data', () => {
    const later = L.filterPrs(bd.prs, { period: 'week' }, '2027-03-01');
    assert.deepEqual(later, []);
  });
});

describe('Д-45: показник', () => {
  it('Д-45: definition, formula, source, threshold from the thresholds file, history', () => {
    const x = bd.indicators.find((i) => i.id === 'week.reworkShareMax');
    assert.equal(x.threshold, 0.3); assert.match(x.definition, /виправлень/u); assert.ok(x.formula && x.source);
    assert.equal(x.history, null);
    assert.equal(bd.indicators.length, bth.register.length);
  });
  it('Д-45: history comes from the data passed in; no history reads «немає даних»', () => {
    const h = L.breakdownData({ now: NOW, th, bth, records: journal, facts, dirsFile, history: [{ id: 'pageMaxAgeMin', date: '2026-12-02', value: 100 }, { id: 'pageMaxAgeMin', date: '2026-12-01', value: 90 }, null, { id: 'pageMaxAgeMin', date: 'x', value: 'y' }] });
    assert.deepEqual(h.indicators.find((i) => i.id === 'pageMaxAgeMin').history, [{ date: '2026-12-01', value: 90 }, { date: '2026-12-02', value: 100 }]);
    const rows = breakdownView(bd, st('#review?view=indicator&indicator=pageMaxAgeMin')).rows;
    assert.ok(rows.some((r) => r.title === 'Історія значень' && r.value === 'немає даних'));
    assert.ok(rows.some((r) => r.value === 'Поріг: 130'));
  });
  it('Д-45: a threshold is never a literal in the code: a changed file gives a changed value', () => {
    const t = JSON.parse(raw); t.week.reworkShareMax = 0.55; t.breakdown.periodDays = 3;
    const b2 = L.loadBreakdownThresholds(t), d2 = L.breakdownData({ now: NOW, th, bth: b2, records: journal, facts, dirsFile });
    assert.equal(d2.indicators.find((i) => i.id === 'week.reworkShareMax').threshold, 0.55);
    assert.equal(d2.from, iso(Date.parse(`${d2.anchor}T00:00:00Z`) - 2 * DAY).slice(0, 10));
    t.breakdown.secondRoundFrom = 3;
    assert.equal(L.breakdownData({ now: NOW, th, bth: L.loadBreakdownThresholds(t), records: journal, facts, dirsFile }).prs.find((p) => p.pr === 1).secondRound, false);
    assert.throws(() => L.loadBreakdownThresholds({ breakdown: {} }), /breakdown/u);
  });
});

describe('Д-46: від числа до записів', () => {
  it('Д-46: a number of «Тиждень» with PRs leads to the list of those PRs; without PRs to the week list', () => {
    assert.equal(L.recordsLink({ prs: [5, 7] }), '#review?view=prs&period=all&ids=5%2C7');
    assert.equal(L.recordsLink({}), '#review?view=prs&period=week');
    assert.equal(L.recordsLink({ direction: D2 }), `#review?view=directions&dir=${encodeURIComponent(D2).replaceAll('%20', '+')}`);
    assert.equal(L.recordsLink({ lead: true }), '#review?view=lead');
  });
  it('Д-46: every row of a level file and the lead row of the resources carry the link', () => {
    const file = { blocks: [{ id: 'a', title: 'A', value: 1, unit: 'x', prs: [3] }, { id: 'b', title: 'B', value: null }] };
    const v = viewModel('week', file, null, NOW);
    assert.ok(v.rows.every((r) => typeof r.link === 'string' && r.link.startsWith('#review?')));
    assert.equal(v.rows[0].link, L.recordsLink({ prs: [3] }));
    const resources = JSON.parse(JSON.stringify(L.resourcesData({ records: journal.filter((r) => r.kind), directions: dirsFile, costOf: () => 0, prices: {}, now: NOW, th })));
    assert.ok(resourcesView(resources, 'week').rows.some((r) => r.link === '#review?view=lead'));
  });
  it('Д-46: the link is followed by the parser to the same records', () => {
    const s = st(L.recordsLink({ prs: [1, 2] }));
    assert.deepEqual(L.filterPrs(bd.prs, s, bd.anchor).map((p) => p.pr).sort(), [1, 2]);
  });
});

describe('Д-47: адреса зберігає вид і відбір', () => {
  it('Д-47: the view and the filter survive a round trip through the address', () => {
    const s = { level: 'review', view: 'prs', dir: D2, group: 'Процес розробки', work: 'дефект', period: 'week', sort: 'tokens', order: 'asc', round2: true, ids: [3, 9] };
    assert.deepEqual(st(L.buildHash(s)), s);
    assert.deepEqual(st(L.buildHash({ level: 'review', view: 'pr', pr: 12 })), { level: 'review', view: 'pr', pr: 12 });
    assert.deepEqual(st(L.buildHash({ level: 'review', view: 'lead', day: '2026-12-01' })), { level: 'review', view: 'lead', day: '2026-12-01' });
  });
  it('Д-47: a broken or unknown address falls back; nothing outside the lists is kept', () => {
    assert.deepEqual(st('#review?view=x&sort=evil&order=up&pr=abc&day=1&ids=1,a,2&period=year'), { level: 'review', view: 'directions', ids: [1, 2] });
    assert.deepEqual(st('#nope'), { level: 'today' }); assert.deepEqual(st(''), { level: 'today' }); assert.deepEqual(st('#week'), { level: 'week' });
    assert.equal(L.buildHash({ level: 'week' }), '#week');
    // АН-12: the number of PR ids an address keeps is `breakdown.listMax` (published in the breakdown), not a literal in code; no cap known, no ids.
    const many = Array.from({ length: bth.listMax + 5 }, (_, i) => i + 1).join(',');
    assert.equal(st(`#review?view=prs&ids=${many}`).ids.length, bth.listMax); assert.equal(bd.listMax, bth.listMax);
    assert.equal(L.parseHash('#review?view=prs&ids=1,2').ids, undefined);
  });
});

describe('Д-40…Д-47: record lines that are null or broken', () => {
  it('a null, a number and an array in the journal do not throw in the builders', () => {
    const junk = [null, 5, 'x', [], { kind: 'pr' }, { kind: 'pr', pr: 9, tokens: [null, 3] }, ...journal];
    assert.doesNotThrow(() => build(junk, [null, 7, ...facts]));
    assert.equal(build(junk, [null]).prs.some((p) => p.pr === 1), true);
    assert.equal(L.breakdownData({ now: NOW, th, bth, records: null, facts, dirsFile }), undefined);
    assert.doesNotThrow(() => L.filterPrs([null, undefined, 3], {}, '2026-12-18'));
    assert.deepEqual(breakdownView(undefined, st('#review')).rows, []);
  });
});

describe('Д-57 for D6: public data', () => {
  const files = () => ({ review: L.levelFile('review', { now: NOW, blocks: [], breakdown: build() }) });
  it('the breakdown is public: every key is on the list, no id, e-mail, path or conversation text', () => {
    assert.deepEqual(L.publicProblems(files()), []);
    const t = JSON.stringify(files());
    for (const bad of ['d809136f', 'знайшов', 'пароль', '@', '.jsonl']) assert.ok(!t.includes(bad), bad);
  });
  it('a key that is not on the list is refused at every level of the breakdown', () => {
    const plant = (m) => { const f = files(); m(f.review.breakdown); return L.publicProblems(f).length > 0; };
    assert.ok(plant((b) => { b.title = 'x'; }));
    assert.ok(plant((b) => { b.directions[0].note = 'x'; }));
    assert.ok(plant((b) => { b.directions[0].roles[0].log = 'x'; }));
    assert.ok(plant((b) => { b.prs[0].body = 'x'; }));
    assert.ok(plant((b) => { b.prs[0].roles[0].path = 'x'; }));
    assert.ok(plant((b) => { b.prs[0].dirLines[0].file = 'x'; }));
    assert.ok(plant((b) => { b.prs[0].timeline[0].actor = 'x'; }));
    assert.ok(plant((b) => { b.prs[0].remarks[0].text = 'x'; }));
    assert.ok(plant((b) => { b.leadDays[0].session = 'x'; }));
    assert.ok(plant((b) => { b.leadDays[0].byPr[0].id = 'x'; }));
    assert.ok(plant((b) => { b.sessions[0].title = 'x'; }));
    assert.ok(plant((b) => { b.sessions[0].directions[0].email = 'x'; }));
    assert.ok(plant((b) => { b.indicators[0].owner = 'x'; }));
    assert.ok(plant((b) => { b.indicators[0].history = [{ date: 'd', value: 1, text: 'x' }]; }));
  });
  it('a secret-shaped or e-mail text in a name is refused; the breakdown only belongs to the review file', () => {
    const f = files(); f.review.breakdown.sessions[0].name = 'a@example.test'; assert.ok(L.publicProblems(f).some((p) => p.includes('e-mail')));
    const g = { week: L.levelFile('week', { now: NOW, blocks: [], breakdown: build() }) };
    assert.ok(L.publicProblems(g).some((p) => p.includes('only the review file')));
  });
  it('a built level set with the breakdown passes assertPublic', () => {
    assert.doesNotThrow(() => L.assertPublic(L.buildLevels({ now: NOW, th, at: {}, breakdown: build() })));
  });
});
