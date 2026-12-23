// «Дашборд розробки» D2 (docs/plans/release-dev-dashboard.md): the level «Сьогодні», one test per Д-item Д-10…Д-17.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as L from '../levels-lib.mjs';
import { STR, viewModel } from '../levels-view.mjs';
import { mainState, chatWaits } from '../state-lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)), DIR = join(HERE, '..');
const RAW = readFileSync(join(DIR, 'thresholds.json'), 'utf8');
const th = L.loadThresholds(RAW), tth = L.loadTodayThresholds(RAW);
const NOW = Date.parse('2026-12-17T12:00:00Z'), DAY = 864e5, MIN = 6e4;
const iso = (ms) => new Date(ms).toISOString();
const ages = L.sourceAges({ github: iso(NOW - 5 * MIN), limit: iso(NOW - 60 * MIN) }, NOW, th);
const STATE = {
  questions: [{ id: 'Q-1', blocking: true, days: 5, impact: { kind: 'start', sp: 30 } }, { id: 'Q-2', blocking: true, days: 1, impact: { kind: 'rows', sp: 8 } }, { id: 'Q-3', blocking: false, days: 40 }],
  decisions: { files: [{ file: 'a.md', date: '2026-12-16', items: [{}, {}] }] },
  stuck: [{ n: 11, why: ['owner'], age: 3.4 }, { n: 12, why: ['ci'], age: 1 }, { n: 13, why: ['lead'], age: 1 }],
  main: { state: 'green', red: 0, since: null },
  limit: { cap: 1000, usedEst: 400, exhaustAt: iso(NOW + 9 * DAY), nextReset: iso(NOW + 3 * DAY), weekSnapshots: 5, forecast: [{ key: 'rel', eta: { mid: '2026-12-30T02:00:00Z' } }] },
  current: { key: 'rel', spDone: 40, spTotal: 80 },
  fcHistory: [{ date: '2026-12-15', rel: { rel: '2026-12-29' } }, { date: '2026-12-16', rel: { rel: '2026-12-29' } }, { date: '2026-12-17', rel: { rel: '2026-12-30' } }],
  dataq: { sessions7: 10, gaps7: 1 },
};
const JOURNAL = [{ kind: 'main-check', date: '2026-12-17', violations: 0 }];
const blocks = (state = STATE, journal = JOURNAL, a = ages) => L.todayBlocks({ now: NOW, state, journal, ages: a, tth });
const by = (bs, id) => bs.find((b) => b.id === id);
const withState = (patch) => ({ ...STATE, ...patch });

describe('Д-10: «Що потрібно від вас?»', () => {
  it('Д-10: counts questions, decisions without approval and PRs waiting for the owner, how long each waited and what it unblocks', () => {
    const b = by(blocks(), 'd10-owner');
    assert.equal(b.value, 2 + 2 + 1);
    assert.deepEqual(b.prs, [11]);
    assert.deepEqual(b.parts, ['питань: 2, найдовше 5 дн', 'рішень без схвалення: 2, найдовше 1 дн', 'PR чекають власника: 1, найдовше 3 дн', 'картки в чаті: немає даних', 'розблокує: 38 SP']);
  });
  it('Д-10: decision cards waiting in project threads come from the block in the body of #179: count and age only, stale or broken block = no data', () => {
    const body = (date, lines) => `# Стан\n\n<!-- owner-waits ${date} -->\n${lines.join('\n')}\n<!-- /owner-waits -->\n- Поза блоком · з 2026-01-01`;
    const now = new Date('2026-12-20T12:00:00Z');
    const lines = ['- Зробити <b>щось</b> · з 2026-12-18', '- Інше · з 2026-12-20', 'не рядок · з 2026-01-01', '- Немає такого дня · з 2026-02-30'];
    assert.deepEqual(chatWaits(body('2026-12-19', lines), now), { n: 2, maxDays: 2, at: '2026-12-19T00:00:00.000Z' });
    assert.deepEqual(chatWaits(body('2026-12-19', lines).replace(/\n/g, '\r\n'), now), { n: 2, maxDays: 2, at: '2026-12-19T00:00:00.000Z' });
    assert.deepEqual(chatWaits(body('2026-12-20', []), now), { n: 0, maxDays: 0, at: '2026-12-20T00:00:00.000Z' });
    assert.equal(chatWaits(body('2026-12-21', []), now).n, 0, 'less than a day ahead');
    assert.equal(chatWaits(body('2026-12-18', []), new Date('2026-12-20T00:00:00Z')).n, 0, 'exactly 2 days old');
    assert.equal(chatWaits(body('2026-12-18', lines), now), null, 'older than 2 days');
    assert.equal(chatWaits(body('2026-12-22', lines), now), null, 'more than a day ahead');
    assert.equal(chatWaits(body('2026-13-01', lines), now), null, 'not a date');
    assert.equal(chatWaits(body('2026-11-31', lines), new Date('2026-12-01T12:00:00Z')), null, 'no such day');
    assert.equal(chatWaits('# Стан\n- А · з 2026-12-20', now), null, 'no block');
    assert.equal(chatWaits(body('2026-12-20', lines).replace('<!-- /owner-waits -->', ''), now), null, 'no closing marker');
    assert.equal(chatWaits(body('2026-12-20', ['* А · з 2026-12-20']), now), null, 'no readable row');
    for (const b of [null, undefined, 7, [body('2026-12-20', lines)]]) assert.equal(chatWaits(b, now), null, 'body is not a string');
    const b = by(blocks(withState({ chat: { n: 3, maxDays: 9 } })), 'd10-owner');
    assert.equal(b.value, 2 + 2 + 1 + 3);
    assert.equal(b.parts[3], 'картки в чаті: 3, найдовше 9 дн');
    const only = L.ownerWaitBlock({ now: NOW, state: { chat: { n: 0, maxDays: 0 } }, tth });
    assert.equal(only.value, 0); assert.equal(only.state, 'у нормі');
  });
  it('Д-10: the waiting threshold comes from thresholds.json (a changed value changes the state)', () => {
    assert.equal(tth.waitDays, JSON.parse(RAW).today.waitDays);
    assert.equal(by(blocks(), 'd10-owner').state, 'вище порога');
    const slow = L.loadTodayThresholds({ ...JSON.parse(RAW), today: { ...JSON.parse(RAW).today, waitDays: 30 } });
    assert.equal(L.ownerWaitBlock({ now: NOW, state: STATE, tth: slow }).state, 'у нормі');
  });
  it('Д-10: no source at all reads «немає даних», not zero; a missing part says so', () => {
    const none = by(blocks({}), 'd10-owner');
    assert.equal(none.value, null); assert.equal(none.state, STR.noData);
    assert.match(by(blocks(withState({ decisions: undefined })), 'd10-owner').parts[1], /немає даних/u);
  });
  it('Д-10: the list with the answer buttons is on the owner page (є)', () => {
    assert.match(readFileSync(join(DIR, 'owner.html'), 'utf8'), /id="focus"/u);
    assert.equal(by(blocks(), 'd10-owner').href, 'owner.html#focus');
  });
});

describe('Д-11: «Чи щось зламано?»', () => {
  it('Д-11: open violations with their age and owner, the state of main (Q-091) and the stuck PRs', () => {
    const j = [{ kind: 'main-check', date: '2026-12-15', violations: 1 }, { kind: 'main-check', date: '2026-12-16', violations: 2 }];
    const b = by(blocks(withState({ main: { state: 'red', red: 2, since: '2026-12-16T10:00:00Z' } }), j), 'd11-broken');
    assert.equal(b.value, 2);
    assert.deepEqual(b.prs, [12]);
    assert.equal(b.parts[0], 'порушень правил: 2, відкриті 2 дн; відповідає: ведучий');
    assert.equal(b.parts[1], 'стан main: червоний, 1 дн, перевірок 2');
    assert.equal(b.parts[2], 'застряглі PR: 1');
  });
  it('Д-11: a violation not closed within the reaction term (reaction.reactionHours, Q-083) or a red main is over the threshold', () => {
    const late = [{ kind: 'main-check', date: '2026-12-15', violations: 1 }];
    assert.equal(by(blocks(STATE, late), 'd11-broken').state, 'вище порога');
    const fresh = [{ kind: 'main-check', date: '2026-12-17', violations: 1 }];
    assert.equal(by(blocks(STATE, fresh), 'd11-broken').state, 'у нормі');
    assert.equal(by(blocks(withState({ main: { state: 'red', red: 1, since: iso(NOW) } }), JOURNAL), 'd11-broken').state, 'вище порога');
    assert.equal(tth.reactionHours, JSON.parse(RAW).reaction.reactionHours);
  });
  it('Д-11: a gap in the days ends the run (the age counts from the last unbroken run)', () => {
    const run = L.violationRun([{ kind: 'main-check', date: '2026-12-10', violations: 1 }, { kind: 'main-check', date: '2026-12-16', violations: 1 }, { kind: 'main-check', date: '2026-12-17', violations: 1 }]);
    assert.equal(run.since, '2026-12-16');
  });
  it('Д-11: a missing journal or main state is «немає даних», never zero or green', () => {
    const b = by(blocks(withState({ main: undefined, stuck: undefined }), []), 'd11-broken');
    assert.equal(b.value, null); assert.equal(b.state, STR.noData);
    const only = by(blocks(withState({ main: undefined }), []), 'd11-broken');
    assert.match(only.parts[0], /немає даних/u); assert.match(only.parts[1], /немає даних/u);
  });
  it('Д-11: a null or odd journal line does not throw (reviewer finding of D3/D4)', () => {
    assert.doesNotThrow(() => blocks(STATE, [null, undefined, 5, 'x', [], { kind: 'main-check' }, { kind: 'main-check', date: 'x', violations: 1 }, ...JOURNAL]));
    assert.doesNotThrow(() => blocks(STATE, null));
    assert.equal(L.violationRun([null]), null);
  });
  it('Д-11: mainState counts only the newest run of a check; an unknown read is null', () => {
    assert.deepEqual(mainState([{ id: 1, name: 'a', status: 'completed', conclusion: 'failure', completed_at: '2026-12-16T01:00:00Z' }, { id: 2, name: 'a', status: 'completed', conclusion: 'success' }]), { state: 'green', red: 0, since: null });
    assert.deepEqual(mainState([{ id: 1, name: 'a', status: 'completed', conclusion: 'failure', completed_at: '2026-12-16T01:00:00Z' }]), { state: 'red', red: 1, since: '2026-12-16T01:00:00Z' });
    assert.equal(mainState([{ id: 1, name: 'a', status: 'in_progress' }]).state, 'pending');
  });
});

describe('Д-12: «Чи вистачить ліміту?»', () => {
  it('Д-12: spent share, the forecast and the number of snapshots', () => {
    const b = by(blocks(), 'd12-limit');
    assert.equal(b.value, 40); assert.equal(b.unit, '%'); assert.equal(b.state, 'у нормі');
    assert.match(b.parts[0], /після скидання/u);
    assert.equal(b.parts[1], 'знімків: 5 за 4 дн тижня');
  });
  it('Д-12: a forecast above the limit and fewer snapshots than days are both flagged', () => {
    const over = by(blocks(withState({ limit: { ...STATE.limit, exhaustAt: iso(NOW + DAY) } })), 'd12-limit');
    assert.equal(over.state, 'прогноз вище ліміту');
    const few = by(blocks(withState({ limit: { ...STATE.limit, weekSnapshots: 2 } })), 'd12-limit');
    assert.equal(few.state, 'знімків менше, ніж днів');
  });
  it('PRC-02 (owner, 2026-12-22): a running promotion adds its row with real and to-the-limit dollars, an ended one does not', () => {
    const promo = { active: true, name: 'Акція', from: '2026-12-10T00:00:00Z', to: '2027-01-04T00:00:00Z', factor: 0.5, source: 's', usdReal: 40, usdLimit: 20 };
    const on = by(blocks(withState({ limit: { ...STATE.limit, promo, recordedUntil: '2026-12-22T04:24:00Z' } })), 'd12-limit');
    assert.ok(on.parts.includes('акція до 4 січня 01:00 (Мадрид): витрачено $40, у ліміт $20 — за записаними сесіями (до 22 грудня 05:24)'), on.parts.join(' | '));
    assert.ok(L.promoPart({ ...promo, usdReal: 99999, usdLimit: 99999 }, '2026-12-22T04:24:00Z').length <= 120, 'the public files refuse longer texts');
    for (const p of [null, { ...promo, active: false }]) assert.doesNotMatch(by(blocks(withState({ limit: { ...STATE.limit, promo: p } })), 'd12-limit').parts.join(), /акція/u);
  });
  it('Д-12: no capacity or no snapshot count is «немає даних»', () => {
    assert.equal(by(blocks(withState({ limit: {} })), 'd12-limit').value, null);
    assert.match(by(blocks(withState({ limit: { ...STATE.limit, weekSnapshots: undefined } })), 'd12-limit').parts[1], /немає даних/u);
  });
});

describe('Д-13: «Чи встигаємо реліз?»', () => {
  it('Д-13: SP done of total, the forecast date and the change per day', () => {
    const b = by(blocks(), 'd13-release');
    assert.equal(b.value, 50);
    assert.deepEqual(b.parts, ['зроблено 40 із 80 SP', 'прогнозна дата: 2026-12-30', 'зміна за добу: +1 дн']);
    assert.equal(b.state, 'у нормі');
  });
  it('Д-13: a shift above the threshold of the file is flagged; without history it says «немає даних»', () => {
    const big = withState({ fcHistory: [{ date: '2026-12-16', rel: { rel: '2026-12-25' } }, { date: '2026-12-17', rel: { rel: '2026-12-30' } }] });
    assert.equal(by(blocks(big), 'd13-release').state, 'вище порога');
    assert.match(by(blocks(withState({ fcHistory: [] })), 'd13-release').parts[2], /немає даних/u);
    assert.equal(by(blocks(withState({ current: null })), 'd13-release').value, null);
  });
});

describe('Д-14: «Чи вірити цифрам сьогодні?»', () => {
  it('Д-14: the age of the data and the incomplete records of the day', () => {
    const b = by(blocks(), 'd14-trust');
    assert.deepEqual(b.parts, ['вік даних: github 5 хв, limit 60 хв', 'неповних записів: 1 із 10']);
    assert.equal(b.state, 'у нормі');
  });
  it('Д-14: more incomplete than the threshold, or a stale source, is flagged; no count is «немає даних»', () => {
    assert.equal(by(blocks(withState({ dataq: { sessions7: 10, gaps7: 3 } })), 'd14-trust').state, 'вище порога');
    const stale = L.sourceAges({ github: iso(NOW - 500 * MIN), limit: iso(NOW) }, NOW, th);
    assert.equal(by(blocks(STATE, JOURNAL, stale), 'd14-trust').state, 'вище порога');
    const nd = by(blocks(withState({ dataq: undefined })), 'd14-trust');
    assert.match(nd.parts[1], /немає даних/u); assert.equal(nd.value, null);
  });
});

describe('Д-15: the level fits a 390 px screen', () => {
  const html = readFileSync(join(DIR, 'levels.html'), 'utf8');
  it('Д-15: viewport, wrapping rows and no fixed width wider than 390 px', () => {
    assert.match(html, /name="viewport" content="width=device-width, initial-scale=1"/u);
    assert.match(html, /\.row \{[^}]*flex-wrap: wrap/u);
    assert.match(html, /overflow-x: hidden/u); assert.match(html, /overflow-wrap: anywhere/u);
    for (const m of html.matchAll(/(?:^|[^-\w])(?:min-)?width:\s*(\d+)px/gu)) assert.ok(Number(m[1]) <= 390, m[0]);
  });
});

describe('Д-16: a block in the norm is one line', () => {
  it('Д-16: the norm block has no details, an over-threshold block keeps them', () => {
    const f = L.levelFile('today', { now: NOW, blocks: blocks() });
    const rows = viewModel('today', f, L.buildLevels({ now: NOW, th, at: { github: iso(NOW), limit: iso(NOW) } }).meta, NOW).rows;
    const norm = rows.find((r) => r.title === 'Чи встигаємо реліз?');
    assert.deepEqual(norm.details, []);
    const over = rows.find((r) => r.title === 'Що потрібно від вас');
    assert.ok(over.details.length > 1);
  });
  it('Д-16: another level keeps the details of a block in the norm', () => {
    const f = L.levelFile('week', { now: NOW, blocks: blocks() });
    assert.ok(viewModel('week', f, null, NOW).rows.find((r) => r.title === 'Чи встигаємо реліз?').details.length);
  });
});

describe('Д-17: answer and limit snapshot from the page, without an agent', () => {
  it('Д-17: the blocks link to the owner page sections with the forms, which exist', () => {
    const owner = readFileSync(join(DIR, 'owner.html'), 'utf8');
    for (const b of blocks()) { const id = b.href.split('#')[1]; assert.match(owner, new RegExp(`id="${id}"`, 'u'), b.href); }
    assert.match(owner, /id="limform"/u); assert.match(owner, /id="questions"/u);
  });
  it('Д-17: every link is a relative page address and the view passes only those', () => {
    const f = L.levelFile('today', { now: NOW, blocks: [{ id: 'x', title: 't', href: 'https://evil.example/x' }, ...blocks()] });
    const rows = viewModel('today', f, null, NOW).rows;
    assert.equal(rows[0].href, null);
    assert.equal(rows[1].href, 'owner.html#focus');
  });
});

describe('Д-57 for D2: only numbers and PR numbers are public', () => {
  it('the built today file passes and every new block field is on the public list', () => {
    const f = L.levelFile('today', { now: NOW, blocks: blocks() });
    assert.deepEqual(L.publicProblems({ today: f }), []);
    for (const b of f.blocks) for (const k of Object.keys(b)) assert.ok(L.PUBLIC_KEYS.block.includes(k), k);
  });
  it('a title, a question, a decision text or an e-mail from state.json never reaches the file', () => {
    const dirty = withState({ questions: [{ id: 'Q-1', blocking: true, days: 1, title: 'secret text', context: 'a@example.test' }], decisions: { files: [{ date: '2026-12-16', title: 'secret', items: [{ text: 'secret' }] }] },
      stuck: [{ n: 11, why: ['owner'], age: 1, title: 'secret title', session: 'abc' }], main: { state: 'red', red: 1, since: iso(NOW), name: 'secret' } });
    const text = JSON.stringify(L.levelFile('today', { now: NOW, blocks: blocks(dirty) }));
    assert.doesNotMatch(text, /secret|a@example\.test|abc/u);
  });
  it('a planted e-mail or nested object in a today block is refused', () => {
    const b = blocks()[0];
    assert.ok(L.publicProblems({ today: L.levelFile('today', { now: NOW, blocks: [{ ...b, parts: ['me@example.com'] }] }) }).some((p) => p.includes('e-mail')));
    assert.ok(L.publicProblems({ today: L.levelFile('today', { now: NOW, blocks: [{ ...b, note: 'x' }] }) }).length);
    assert.ok(L.publicProblems({ today: L.levelFile('today', { now: NOW, blocks: [{ ...b, prs: [{ x: 1 }] }] }) }).some((p) => p.includes('nested')));
  });
  it('the CLI writes today.json with five blocks from a state file and a journal with a null line', () => {
    const d = mkdtempSync(join(tmpdir(), 'lv2-'));
    writeFileSync(join(d, 'state.json'), JSON.stringify({ asOf: iso(NOW), ...STATE }));
    writeFileSync(join(d, 'j.jsonl'), `null\n${JSON.stringify(JOURNAL[0])}\nnot json\n`);
    execFileSync('node', [join(DIR, 'levels.mjs'), '--state', join(d, 'state.json'), '--out-dir', join(d, 'out'), '--now', iso(NOW), '--journal', join(d, 'j.jsonl')], { cwd: d });
    const t = JSON.parse(readFileSync(join(d, 'out', 'today.json'), 'utf8'));
    assert.equal(t.blocks.length, 5);
    assert.equal(JSON.parse(readFileSync(join(d, 'out', 'meta.json'), 'utf8')).ok, true);
  });
  it('the thresholds are read from the file: a missing key is refused', () => {
    assert.throws(() => L.loadTodayThresholds({ ...JSON.parse(RAW), today: {} }), /today\./u);
  });
});
