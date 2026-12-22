// «Дашборд розробки» D5 (docs/plans/release-dev-dashboard.md): «Тиждень», процес і довіра; пороги, позначки змін.
// One test group per Д-item: Д-26…Д-29, Д-31…Д-33, Д-36, plus the public-data test of every new field.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as L from '../levels-lib.mjs';
import * as D from '../levels-d5.mjs';
import { STR, viewModel, chartView } from '../levels-view.mjs';
import { parseLog } from '../../pr-rules/lib/process-changes.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)), DIR = join(HERE, '..'), ROOT = join(DIR, '..', '..');
const raw = readFileSync(join(DIR, 'thresholds.json'), 'utf8');
const th = L.loadThresholds(raw), wth = L.loadWeekThresholds(raw), pth = D.loadProcessThresholds(raw);
const NOW = Date.parse('2026-12-19T12:00:00Z'), DAY = 864e5;
const iso = (ms) => new Date(ms).toISOString();
const dayStr = (ms) => iso(ms).slice(0, 10);
const by = (bs, id) => bs.find((b) => b.id === id);
const tok = (n) => [{ role: 'a', model: 'sonnet', input: 0, cacheWrite: 0, cacheRead: 0, output: n }];
// PRs: 3 before the change (day -20, 100 000 tokens) and 3 after it (day -5, 60 000 tokens); the change is on day -10.
const prs = [[-16, 100000], [-15, 100000], [-14, 100000], [-6, 60000], [-5, 60000], [-4, 60000]].map(([d, n], i) => ({ kind: 'pr', pr: 100 + i, at: iso(NOW + d * DAY), tokens: tok(n) }));
const CHANGE = { id: 'PC-2026-12-09-1', date: dayStr(NOW - 10 * DAY), change: 'Скорочення правил', effect: 'менше токенів на PR', metric: 'токени на PR', checkOn: dayStr(NOW - 1 * DAY), pr: 1888 };
const log = (...evs) => parseLog(evs.map((e) => JSON.stringify(e)).join('\n'));
const changes = (events, journal = prs, extra = {}) => D.processChangeBlocks({ now: NOW, th: wth, pth, changeLog: log(...events), journal, ...extra });

describe('Д-26: did the process changes help', () => {
  it('Д-26: a change shows the date, the expected effect, the indicator, before, after and the state «справдилось»', () => {
    const [b] = changes([CHANGE]);
    assert.equal(b.id, 'd26-PC-2026-12-09-1');
    assert.match(b.title, /2026-12-09/u);
    assert.deepEqual(b.parts.slice(0, 4), ['очікуваний ефект: менше токенів на PR', 'показник: токени на PR; рахуємо токени на PR', 'до: 100', 'після: 60']);
    assert.equal(b.state, 'справдилось');
    assert.deepEqual(b.prs, [1888]);
  });
  it('Д-26: the state is «ні» when the indicator did not fall, «ще рано» before the check date, «немає даних» without PRs', () => {
    const worse = prs.map((p) => ({ ...p, tokens: tok(new Date(p.at) > NOW - 10 * DAY ? 120000 : 100000) }));
    assert.equal(changes([CHANGE], worse)[0].state, 'ні');
    assert.equal(changes([{ ...CHANGE, checkOn: dayStr(NOW + 5 * DAY) }])[0].state, 'ще рано');
    const none = changes([CHANGE], [])[0];
    assert.equal(none.state, L.NO_DATA);
    assert.ok(none.parts.includes(`до: ${L.NO_DATA}`));
  });
  it('Д-26: the disclosure is a chart of the indicator by weeks with the mark of the change', () => {
    const [b] = changes([CHANGE]);
    assert.equal(b.series.length, pth.chartWeeks);
    assert.ok(b.marks.some((m) => m.includes(CHANGE.date) && m.endsWith('процес')));
    const c = chartView(b);
    assert.ok(c.line.includes(','));
    assert.equal(c.marks.length, 1);
  });
  it('Д-26: events older than the window are not shown, at most changeBlocksMax blocks, a closed event is marked', () => {
    const old = { ...CHANGE, id: 'PC-old', date: dayStr(NOW - (pth.changeWindowDays + 5) * DAY), checkOn: dayStr(NOW - 1 * DAY) };
    assert.deepEqual(changes([old]).map((b) => b.id), []);
    const many = Array.from({ length: pth.changeBlocksMax + 3 }, (_, i) => ({ ...CHANGE, id: `PC-n${i}` }));
    assert.equal(changes(many).length, pth.changeBlocksMax);
    const closed = D.processChangeBlocks({ now: NOW, th: wth, pth, changeLog: log(CHANGE, { check: CHANGE.id, date: dayStr(NOW), result: 'ok' }), journal: prs })[0];
    assert.ok(closed.parts.at(-1).endsWith('закрито'));
  });
  it('Д-26: a text that would not pass the public check shows «немає даних», not the text', () => {
    const [b] = changes([{ ...CHANGE, effect: 'пише на me@example.com', metric: 'див. someone/private-repo' }]);
    assert.equal(b.parts[0], `очікуваний ефект: ${L.NO_DATA}`);
    assert.ok(b.parts[1].startsWith(`показник: ${L.NO_DATA}`));
  });
});

describe('Д-27: are the rules kept', () => {
  const mc = (d, v, byCheck) => ({ kind: 'main-check', date: dayStr(NOW + d * DAY), violations: v, byCheck });
  const rules = (journal, facts = [], rulesChars = 90000) => D.ruleBlocks({ now: NOW, th: wth, pth, journal, facts, rulesChars });
  it('Д-27: violations of the week by kind, with a threshold and the days that have a line', () => {
    const b = by(rules([mc(-1, 2, { 'price-age': 1, 'rules-volume': 1 }), mc(-2, 1, { 'price-age': 1 }), mc(-30, 9, { x: 9 })]), 'd27-violations');
    assert.equal(b.value, 3);
    assert.deepEqual(b.parts, ['price-age: 2', 'rules-volume: 1']);
    assert.equal(b.have, 2);
    assert.equal(b.of, wth.periodDays);
    assert.equal(b.over, true);
    assert.equal(b.threshold, pth.violationsMax);
  });
  it('Д-27: no daily-check lines is «немає даних», never zero', () => {
    const b = by(rules([]), 'd27-violations');
    assert.equal(b.value, null);
    assert.equal(b.state, L.NO_DATA);
  });
  it('Д-27: the time to reaction has no source yet: «немає даних» with the threshold from the file', () => {
    const b = by(rules([]), 'd27-reaction');
    assert.equal(b.value, null);
    assert.equal(b.threshold, JSON.parse(raw).reaction.reactionHours);
  });
  it('Д-27: size exceptions are counted from the labels of the week PRs', () => {
    const facts = [{ kind: 'gh-facts', pr: 100, mergedAt: iso(NOW - 2 * DAY), labels: ['size-exception'] }, { kind: 'gh-facts', pr: 101, mergedAt: iso(NOW - DAY), labels: [] }];
    const j = [{ kind: 'pr', pr: 100, at: iso(NOW - 2 * DAY) }, { kind: 'pr', pr: 101, at: iso(NOW - DAY) }];
    const b = by(rules(j, facts), 'd27-exceptions');
    assert.deepEqual([b.value, b.prs, b.have, b.of], [1, [100], 2, 2]);
    assert.equal(by(rules(j, []), 'd27-exceptions').state, L.NO_DATA);
  });
  it('Д-27: the volume of the rules against the limit of the file; an unknown volume is «немає даних»', () => {
    const over = by(rules([], [], JSON.parse(raw).completeness.rulesLimit + 1), 'd27-rules');
    assert.equal(over.over, true);
    assert.equal(over.threshold, JSON.parse(raw).completeness.rulesLimit);
    assert.equal(by(rules([], [], 1000), 'd27-rules').over, false);
    assert.equal(by(rules([], [], null), 'd27-rules').state, L.NO_DATA);
  });
});

describe('Д-28: releases, state and forecast', () => {
  const state = { current: { key: 'dev-dashboard', spDone: 10, spTotal: 40, rowsDone: 2, rowsTotal: 8 },
    limit: { forecast: [{ key: 'dev-dashboard', eta: { mid: '2027-01-10T00:00:00.000Z', weeks: 3 }, sp: 30, status: 'active' }, { key: 'cloud', eta: { mid: '2027-06-01T00:00:00.000Z', weeks: 20.04 }, sp: 90, status: 'preparing' }, { key: 'mvp', eta: null, sp: null, status: 'planned' }] },
    scope: { releases: [{ release: 'PoC', was: 100, now: 90 }, { release: 'MVP', was: 50, now: 50 }] } };
  const rel = (s = state) => D.releaseBlocks({ now: NOW, pth, state: s });
  it('Д-28: the current release shows SP done of total and the forecast date', () => {
    const b = by(rel(), 'd28-current');
    assert.deepEqual([b.value, b.unit], [10, 'SP із 40']);
    assert.ok(b.parts.includes('прогноз: 2027-01-10'));
  });
  it('Д-28: each release ahead shows weeks to ready; over the threshold is marked; no estimate is «немає даних»', () => {
    assert.equal(by(rel(), 'd28-cloud').over, true);
    assert.equal(by(rel(), 'd28-cloud').value, 20);
    assert.equal(by(rel(), 'd28-mvp').state, L.NO_DATA);
    assert.equal(by(rel(), 'd28-dev-dashboard').over, false);
  });
  it('Д-28: the scope change of the week is the sum of moves per release, no state is «немає даних»', () => {
    const b = by(rel(), 'd28-scope');
    assert.equal(b.value, 10);
    assert.deepEqual(b.parts, ['PoC: 100 → 90']);
    assert.equal(by(rel({}), 'd28-scope').state, L.NO_DATA);
    assert.equal(by(rel({}), 'd28-current').state, L.NO_DATA);
    assert.equal(by(rel({ scope: { error: 'x' } }), 'd28-scope').value, null);
  });
});

describe('Д-29: the limit and the forecast', () => {
  const state = { limit: { pctEst: 0.62, exhaustAt: '2026-12-22T10:00:00.000Z', nextReset: '2026-12-24T02:00:00.000Z' },
    fcHistory: [{ date: dayStr(NOW - 8 * DAY), rel: { cloud: '2027-05-01', mvp: '2027-08-01' } }, { date: dayStr(NOW - 1 * DAY), rel: { cloud: '2027-05-04', mvp: '2027-08-20' } }, { date: dayStr(NOW), rel: { cloud: '2027-05-04', mvp: '2027-08-20' } }] };
  const snaps = (n) => Array.from({ length: n }, (_, i) => ({ at: iso(NOW - i * DAY) }));
  const lim = (s = state, snapshots = snaps(6)) => D.limitBlocks({ now: NOW, th: wth, pth, state: s, snapshots });
  it('Д-29: the used share of the limit with the threshold; over 100 % is marked', () => {
    assert.deepEqual([by(lim(), 'd29-limit').value, by(lim(), 'd29-limit').over], [62, false]);
    assert.equal(by(lim({ ...state, limit: { pctEst: 1.2 } }), 'd29-limit').over, true);
  });
  it('PRC-02 (owner, 2026-12-22): a running promotion adds its row', () => {
    const promo = { active: true, name: 'Акція', from: '2026-12-10T00:00:00Z', to: '2027-01-04T00:00:00Z', factor: 0.5, source: 's', usdReal: 40, usdLimit: 20 };
    assert.match(by(lim({ ...state, limit: { ...state.limit, promo, recordedUntil: '2026-12-22T04:24:00Z' } }), 'd29-limit').parts.join('|'), /акція до 4 січня 01:00 \(Мадрид\).*витрачено \$40, у ліміт \$20 — за записаними сесіями \(до 22 грудня 05:24\)/u);
    assert.doesNotMatch(by(lim(), 'd29-limit').parts.join(), /акція/u);
  });
  it('Д-29: the forecast accuracy is the shift of the forecast date over the period, per release', () => {
    const b = by(lim(), 'd29-accuracy');
    assert.equal(b.value, 19);
    assert.deepEqual(b.parts, ['cloud: +3 дн.', 'mvp: +19 дн.']);
    assert.equal(b.over, true);
    assert.equal(by(lim({ ...state, fcHistory: state.fcHistory.slice(1) }), 'd29-accuracy').state, L.NO_DATA);
  });
  it('Д-29: the completeness of the snapshots counts days with a snapshot; fewer than the threshold is marked; no file is «немає даних»', () => {
    const b = by(lim(), 'd29-snapshots');
    assert.deepEqual([b.value, b.of, b.over], [6, wth.periodDays, false]);
    assert.equal(by(lim(state, snaps(2)), 'd29-snapshots').over, true);
    assert.equal(by(lim(state, null), 'd29-snapshots').state, L.NO_DATA);
  });
});

describe('Д-31: how far the numbers can be trusted', () => {
  const sources = L.sourceAges({ github: iso(NOW - 30 * 6e4), limit: iso(NOW - 3000 * 6e4) }, NOW, th);
  const journal = [{ kind: 'correction', reason: 'latest-totals', target: 'lead-day 2026-12-15' }, { kind: 'correction', reason: 'retro-step-split', target: 'pr#12' }];
  const trust = (o = {}) => D.trustBlocks({ pth, sources, numbers: { have: 9, of: 10 }, journal, ...o });
  it('Д-31: each source shows its age against its threshold; a stale one is over', () => {
    assert.deepEqual([by(trust(), 'd31-github').value, by(trust(), 'd31-github').over], [30, false]);
    assert.equal(by(trust(), 'd31-limit').over, true);
    assert.equal(by(trust({ sources: [] }), 'd31-github').state, L.NO_DATA);
  });
  it('Д-31: the completeness and the counts of fixed and restored records', () => {
    const b = by(trust(), 'd31-complete');
    assert.deepEqual([b.value, b.have, b.of], [90, 9, 10]);
    assert.deepEqual(b.parts, ['виправлених записів: 1', 'відновлених записів: 1']);
    assert.equal(by(trust({ numbers: { have: 1, of: 10 } }), 'd31-complete').over, true);
    assert.equal(by(trust({ numbers: { have: 0, of: 0 } }), 'd31-complete').state, L.NO_DATA);
  });
});

describe('Д-32: every number has its threshold from the file', () => {
  const all = () => D.processTrustBlocks({ now: NOW, th: wth, pth, changeLog: log(CHANGE), journal: prs, facts: [], state: { current: { key: 'x', spDone: 1, spTotal: 2 }, limit: { pctEst: 0.5 } }, snapshots: [], rulesChars: 1000,
    sources: L.sourceAges({}, NOW, th), weekBlocks: [], changed: { tag: 'req-baseline-x', changed: 1, total: 8 } });
  it('Д-32: every block of D5 carries a numeric threshold and a boolean «over»; the page shows the threshold and marks an exceeded one', () => {
    for (const b of all()) { assert.equal(typeof b.threshold, 'number', b.id); assert.equal(typeof b.over, 'boolean', b.id); }
    const rows = viewModel('week', { blocks: [{ id: 'a', title: 'a', value: 5, unit: 'x', threshold: 3, over: true, state: 'вище порога' }, { id: 'b', title: 'b', value: null, threshold: 0.5, over: false }] }, null, NOW).rows;
    assert.deepEqual([rows[0].over, rows[0].thresholdText, rows[1].thresholdText, rows[1].noData], [true, 'поріг 3', 'поріг 0,5', true]);
  });
  it('Д-32: the thresholds are read from thresholds.json: a changed value changes the result without a code change, a missing one is an error', () => {
    const cfg = JSON.parse(raw);
    cfg.process.violationsMax = 5;
    const p2 = D.loadProcessThresholds(cfg);
    const b = by(D.ruleBlocks({ now: NOW, th: wth, pth: p2, journal: [{ kind: 'main-check', date: dayStr(NOW - DAY), violations: 3, byCheck: {} }], facts: [], rulesChars: 1 }), 'd27-violations');
    assert.deepEqual([b.threshold, b.over], [5, false]);
    delete cfg.process.chartWeeks;
    assert.throws(() => D.loadProcessThresholds(cfg), /process\.chartWeeks/u);
  });
  it('Д-32: every threshold of the process section has a row in the register of АН-12', () => {
    const cfg = JSON.parse(raw), paths = new Set(cfg.register.map((r) => r.path));
    for (const k of ['effectMinPct', 'forecastShiftDaysMax', 'scopeChangeItemsMax', 'snapshotsMinPerWeek', 'limitShareMax', 'releaseEtaWeeksMax', 'completenessMinPct', 'restoredMax', 'changedSharePctMax']) assert.ok(paths.has(`process.${k}`), k);
  });
  it('Д-32: no threshold number is written in the code of D5 (only property reads)', () => {
    const src = readFileSync(join(DIR, 'levels-d5.mjs'), 'utf8').split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n');
    assert.doesNotMatch(src, /(?:>|<|>=|<=)\s*(?:[2-9]|\d{2,})\b/u);
  });
});

describe('Д-33: the marks of changes on the charts', () => {
  const frame = { now: NOW, weeks: 8, periodDays: 7 };
  it('Д-33: process changes and definition changes get a mark in their week; the weekly series puts the median in its week', () => {
    const m = D.changeMarks([{ date: dayStr(NOW - 2 * DAY), kind: 'процес' }, { date: dayStr(NOW - 20 * DAY), kind: 'визначення' }, { date: dayStr(NOW - 400 * DAY), kind: 'процес' }], frame);
    assert.deepEqual(m, [`7 ${dayStr(NOW - 2 * DAY)} процес`, `5 ${dayStr(NOW - 20 * DAY)} визначення`]);
    const s = D.weeklySeries([{ at: NOW - DAY, v: 10 }, { at: NOW - 2 * DAY, v: 20 }, { at: NOW - 30 * DAY, v: 5 }], frame);
    assert.deepEqual([s.length, s[7], s[3], s[0]], [8, 15, 5, null]);
  });
  it('Д-33: the chart of the violations carries the marks of the definition changes of the journal; the chart view puts them at the week', () => {
    const c = chartView({ series: [1, null, 3, 2], marks: ['2 2026-12-01 процес', '9 2026-12-01 x', 'junk'] });
    assert.deepEqual(c.marks, [{ x: 133.3, label: 'процес 2026-12-01' }]);
    assert.equal(c.line.split(' ').length, 3);
    assert.equal(chartView({ series: [null, null] }), null);
    assert.equal(chartView({}), null);
  });
  it('Д-33: the definition changes given to the builder get marks on the chart of a process change', () => {
    const [b] = changes([CHANGE], prs, { definitionChanges: [{ date: dayStr(NOW - 3 * DAY) }] });
    assert.ok(b.marks.some((x) => x.endsWith('визначення')));
  });
});

describe('Д-36: restored data is marked', () => {
  it('Д-36: the records restored backwards (retro) are counted and named by their target', () => {
    const j = [{ kind: 'correction', reason: 'retro-step-split', target: 'pr#12' }, { kind: 'correction', reason: 'retro-step-split', target: 'lead-day 2026-12-10' }, { kind: 'correction', reason: 'latest-totals', target: 'pr#13' }];
    const b = by(D.trustBlocks({ pth, sources: [], numbers: null, journal: j }), 'd36-restored');
    assert.deepEqual([b.value, b.parts], [2, ['pr#12', 'lead-day 2026-12-10']]);
    assert.equal(b.question, 'Чи є відновлені заднім числом дані?');
  });
  it('Д-36: no restored records is 0 (the journal is known), an unsafe target is dropped', () => {
    assert.equal(by(D.trustBlocks({ pth, sources: [], numbers: null, journal: [] }), 'd36-restored').value, 0);
    assert.equal(by(D.trustBlocks({ pth, sources: [], numbers: null, journal: null }), 'd36-restored').state, L.NO_DATA);
    const b = by(D.trustBlocks({ pth, sources: [], numbers: null, journal: [{ kind: 'correction', reason: 'retro-step-split', target: 'a@b.example' }] }), 'd36-restored');
    assert.deepEqual([b.value, b.parts], [1, []]);
  });
});

describe('D5: robustness and public data', () => {
  const junk = [null, 7, 'x', [], { kind: 'pr' }, { kind: 'main-check', date: 5, violations: 'a' }, { kind: 'correction' }, { kind: 'gh-facts', pr: 1, labels: 'x' }];
  it('a null or broken journal line, facts line or snapshot does not throw in any builder', () => {
    const a = { now: NOW, th: wth, pth, changeLog: { events: [null, 3, { id: 'x' }], checks: [null] }, journal: junk, facts: junk, state: { current: null, limit: { forecast: [null, 4] }, scope: { releases: [null] }, fcHistory: [null, {}] },
      snapshots: junk, rulesChars: null, sources: [null, 3], weekBlocks: [null] };
    assert.doesNotThrow(() => D.processTrustBlocks(a));
    assert.doesNotThrow(() => D.processTrustBlocks({ ...a, changeLog: null, journal: null, facts: null, state: null, snapshots: null, sources: null, weekBlocks: null }));
  });
  const build = () => {
    const d5 = D.processTrustBlocks({ now: NOW, th: wth, pth, changeLog: log(CHANGE), journal: [...prs, { kind: 'main-check', date: dayStr(NOW - DAY), violations: 1, byCheck: { 'price-age': 1 } }, { kind: 'correction', reason: 'retro-step-split', target: 'pr#12' }],
      facts: [], state: { current: { key: 'dev-dashboard', spDone: 1, spTotal: 2 }, limit: { pctEst: 0.4, forecast: [{ key: 'cloud', eta: { mid: '2027-05-04T00:00:00Z', weeks: 4 }, sp: 3, status: 'active' }] }, scope: { releases: [{ release: 'PoC', was: 1, now: 2 }] } },
      snapshots: [], rulesChars: 5, sources: L.sourceAges({ github: iso(NOW) }, NOW, th), weekBlocks: [] });
    return L.buildLevels({ now: NOW, th, at: { github: iso(NOW) }, blocks: { week: d5 } });
  };
  it('every field of every D5 block is on the public list and passes the scan', () => {
    const f = build();
    assert.deepEqual(L.publicProblems(f), []);
    const used = new Set(f.week.blocks.flatMap((b) => Object.keys(b)));
    for (const k of ['over', 'series', 'marks', 'threshold', 'parts', 'prs', 'have', 'of']) assert.ok(used.has(k), k);
    for (const k of used) assert.ok(L.PUBLIC_KEYS.block.includes(k), k);
  });
  it('a planted field, an e-mail in a mark, a session id key and a nested object in D5 blocks are refused', () => {
    const plant = (mutate) => { const f = structuredClone(build()); mutate(f.week.blocks[0]); return L.publicProblems(f); };
    assert.ok(plant((b) => { b.session = 'x'; }).length);
    assert.ok(plant((b) => { b.marks = ['me@example.com']; }).length);
    assert.ok(plant((b) => { b.series = [{ v: 1 }]; }).length);
    assert.ok(plant((b) => { b.parts = ['https://evil.example/x']; }).length);
    assert.ok(plant((b) => { b.over = { a: 1 }; }).length);
  });
  it('the builder reads the log, the daily-check lines and the snapshots in the CLI; a null line and a missing file do not fail it', () => {
    const d = mkdtempSync(join(tmpdir(), 'd5-'));
    writeFileSync(join(d, 'state.json'), JSON.stringify({ asOf: iso(NOW) }));
    writeFileSync(join(d, 'log.jsonl'), `${JSON.stringify(CHANGE)}\nnull\n`);
    writeFileSync(join(d, 'mc.jsonl'), `${JSON.stringify({ kind: 'main-check', date: dayStr(NOW - DAY), violations: 2, byCheck: { 'price-age': 2 } })}\nnull\n{broken\n`);
    writeFileSync(join(d, 'j.jsonl'), `${prs.map((r) => JSON.stringify(r)).join('\n')}\nnull\n`);
    const go = (extra) => { execFileSync('node', [join(DIR, 'levels.mjs'), '--state', join(d, 'state.json'), '--out-dir', join(d, 'o'), '--now', iso(NOW), '--journal', join(d, 'j.jsonl'), ...extra], { cwd: d }); return JSON.parse(readFileSync(join(d, 'o', 'week.json'), 'utf8')); };
    const w = go(['--change-log', join(d, 'log.jsonl'), '--main-check', join(d, 'mc.jsonl'), '--snapshots', join(d, 'none.jsonl')]);
    assert.equal(by(w.blocks, 'd26-PC-2026-12-09-1').state, 'справдилось');
    assert.equal(by(w.blocks, 'd27-violations').value, 2);
    assert.equal(by(w.blocks, 'd29-snapshots').state, L.NO_DATA);
  });
  it('the workflow keeps its permissions: no new permission for D5', () => {
    const wf = readFileSync(join(ROOT, '.github', 'workflows', 'progress-dashboard.yml'), 'utf8');
    assert.doesNotMatch(wf, /(?:issues|pull-requests|actions|packages|id-token): write/u);
    assert.ok(STR.d5.over);
  });
});

describe('ПРЛ-18: the share of changed requirement items', () => {
  const blocks = (changed) => D.processTrustBlocks({ now: NOW, th: wth, pth, changeLog: [], journal: [], facts: [], state: {}, snapshots: null, rulesChars: 0, sources: [], weekBlocks: [], changed });
  it('ПРЛ-18 AC 1: «1 з N» and the percent come from the JSON of req-check', () => {
    const b = by(blocks({ tag: 'req-baseline-alpha', release: 'alpha', changed: 1, total: 8 }), 'prl18-changed');
    assert.deepEqual([b.value, b.unit, b.have, b.of], [12.5, '%', undefined, undefined]);
    assert.equal(b.parts[0], '1 з 8');
    assert.equal(L.publicProblems({ week: { schema: 1, blocks: [b] } }).length, 0);
    assert.deepEqual([b.threshold, b.over], [pth.changedSharePctMax, false]);
    assert.equal(by(blocks({ tag: 'req-baseline-alpha', changed: 8, total: 8 }), 'prl18-changed').over, true);
  });
  it('ПРЛ-18 AC 2: no change is 0 %, a missing or broken input is «немає даних», not 0 %', () => {
    assert.equal(by(blocks({ tag: 'req-baseline-alpha', changed: 0, total: 8 }), 'prl18-changed').value, 0);
    for (const bad of [undefined, null, { changed: 9, total: 8 }, { changed: 0, total: 0 }, { changed: '1', total: 8 }]) {
      const b = by(blocks(bad), 'prl18-changed');
      assert.equal(b.value, null);
      assert.equal(b.state, L.NO_DATA);
    }
  });
  it('ПРЛ-18 AC 1: the share does not enter the completeness of Д-31 and the page does not mark it «є для k із N»', () => {
    const wk = [{ id: 'w', value: 1, have: 9, of: 10 }];
    const d31 = (changed) => by(D.processTrustBlocks({ now: NOW, th: wth, pth, changeLog: [], journal: [], facts: [], state: {}, snapshots: null, rulesChars: 0, sources: [], weekBlocks: wk, changed }), 'd31-complete');
    assert.deepEqual([d31({ tag: 'req-baseline-alpha', changed: 0, total: 76 }).have, d31({ tag: 'req-baseline-alpha', changed: 0, total: 76 }).of], [d31(undefined).have, d31(undefined).of]);
    const row = viewModel('week', { blocks: [by(blocks({ tag: 'req-baseline-alpha', changed: 1, total: 8 }), 'prl18-changed')] }, null, NOW).rows[0];
    assert.equal(row.partial, false);
    assert.equal(row.mark, null);
  });
});
