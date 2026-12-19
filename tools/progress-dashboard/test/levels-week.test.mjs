// «Дашборд розробки» D4 (docs/plans/release-dev-dashboard.md): «Тиждень», результат і якість — one test group per Д-item.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as L from '../levels-lib.mjs';
import { STR, viewModel } from '../levels-view.mjs';
import { spOfLines } from '../state-lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)), DIR = join(HERE, '..'), ROOT = join(DIR, '..', '..');
const raw = readFileSync(join(DIR, 'thresholds.json'), 'utf8');
const th = L.loadThresholds(raw), wth = L.loadWeekThresholds(raw);
const NOW = Date.parse('2026-12-17T12:00:00Z'), H = 36e5;
const iso = (ms) => new Date(ms).toISOString();
const DIRS = { 'Сервер і дані': 'Продукт', 'Дашборд розробки': 'Процес розробки' };
const tok = (role, n) => ({ role, model: 'sonnet', input: 0, cacheWrite: 0, cacheRead: 0, output: n });

// PR 1: product, 1000 lines (5 SP), 50 000 tokens; PR 2: product, 100 lines (1 SP), 40 000; PR 3: process, 20 000; PR 4: old, outside the week.
const journal = [
  { kind: 'pr', pr: 1, at: iso(NOW - 3 * 864e5), work: 'робота', dir: 'Сервер і дані', diff: { test: 500, src: 400, doc: 100, generated: 9 }, tokens: [tok('a', 30000), tok('r', 10000), tok('f', 10000)] },
  { kind: 'pr', pr: 2, at: iso(NOW - 2 * 864e5), work: 'дефект', dir: 'Сервер і дані', diff: { test: 50, src: 40, doc: 10, generated: 0 }, tokens: [tok('a', 20000), tok('f', 10000), tok('c', 10000)] },
  { kind: 'pr', pr: 3, at: iso(NOW - 864e5), work: 'накладні', dir: 'Дашборд розробки', diff: { test: 1, src: 1, doc: 1, generated: 0 }, tokens: [tok('a', 20000)] },
  { kind: 'pr', pr: 4, at: iso(NOW - 30 * 864e5), work: 'робота', dir: 'Сервер і дані', diff: { test: 1, src: 1, doc: 1, generated: 0 }, tokens: [tok('a', 99999)] },
  { kind: 'lead-day', date: '2026-12-16' },
];
const fact = (pr, o = {}) => ({ kind: 'gh-facts', pr, createdAt: iso(NOW - 3 * 864e5), firstReviewAt: iso(NOW - 3 * 864e5 + 2 * H), mergedAt: iso(NOW - 3 * 864e5 + 10 * H),
  rounds: 0, syncs: 0, conflicts: 0, ciRuns: 2, ciMin: 10, remarks: { ready: 1, changes: 0, security: 0, inline: 0 }, ...o });
const facts = [fact(1, { rounds: 1, syncs: 2, ciMin: 30, remarks: { ready: 1, changes: 3, security: 1, inline: 2 }, conflicts: 1 }),
  fact(2, { mergedAt: iso(NOW - 2 * 864e5 + 30 * H), createdAt: iso(NOW - 2 * 864e5), firstReviewAt: iso(NOW - 2 * 864e5 + 4 * H), ciMin: 5 }),
  fact(3, { mergedAt: iso(NOW - 864e5 + 6 * H), createdAt: iso(NOW - 864e5), firstReviewAt: null, syncs: 1, ciMin: 5 })];
const run = (j = journal, f = facts) => L.weekQualityBlocks({ now: NOW, journal: j, facts: f, th: wth, directions: DIRS });
const by = (bs, id) => bs.find((b) => b.id === id);

describe('Д-21: tokens per unit of the result', () => {
  it('Д-21: the product directions give tokens per actual SP (median and spread), the rest tokens per PR', () => {
    const bs = run();
    // PR 1: 1000 lines → 5 SP → 10 000 per SP; PR 2: 100 lines → 1 SP → 40 000 per SP; median 25 000.
    const p = by(bs, 'd21-product');
    assert.equal(p.value, 25); assert.equal(p.unit, 'тис. токенів на SP'); assert.match(p.spread, /від 10 до 40/u);
    assert.deepEqual(p.prs, [2, 1]); // the most expensive first
    assert.equal(by(bs, 'd21-other').value, 20); assert.equal(by(bs, 'd21-other').unit, 'тис. токенів на PR');
    assert.equal(by(bs, 'd21-product').have, 2);
  });
  it('Д-21: the actual SP is the formula of docs/process/sp.md, the same as the page state uses', () => {
    for (const l of [0, 1, 99, 100, 300, 1000, 3500, 50000]) assert.equal(L.actualSp(l), spOfLines(l), String(l));
  });
  it('Д-21: a PR without a diff or tokens is not counted as zero; no product PR gives «немає даних»', () => {
    const j = journal.map((r) => (r.pr === 2 ? { ...r, diff: undefined } : r));
    const p = by(run(j), 'd21-product');
    assert.equal(p.value, 10); assert.equal(p.have, 1); assert.equal(p.of, 2);
    const none = by(run([]), 'd21-product');
    assert.equal(none.value, null); assert.equal(none.state, L.NO_DATA);
  });
});

describe('Д-23: where the time stands', () => {
  it('Д-23: the median time to the first review and to the merge, CI minutes, the slowest PRs', () => {
    const bs = run();
    assert.equal(by(bs, 'd23-review').value, 3); // PR 1: 2 h, PR 2: 4 h; PR 3 had no review (not zero)
    assert.equal(by(bs, 'd23-review').have, 2);
    const m = by(bs, 'd23-merge');
    assert.equal(m.value, 10); assert.deepEqual(m.prs, [2, 1, 3]); // 30 h, 10 h, 6 h
    assert.equal(by(bs, 'd23-ci').value, 40); assert.equal(by(bs, 'd23-ci').unit, 'хв');
  });
  it('Д-23: the lead waiting has no source yet and says «немає даних», not 0', () => {
    const w = by(run(), 'd23-lead');
    assert.equal(w.value, null); assert.equal(w.state, L.NO_DATA);
    assert.equal(viewModel('week', { blocks: [w] }, null, NOW).rows[0].noData, true);
  });
  it('Д-23: without the A6 facts the time blocks say «немає даних»', () => {
    for (const id of ['d23-review', 'd23-merge', 'd23-ci']) assert.equal(by(run(journal, []), id).state, L.NO_DATA, id);
  });
});

describe('Д-24: quality', () => {
  it('Д-24: the share of PRs with a second round, its causes, and the threshold from the file', () => {
    const b = by(run(), 'd24-second');
    assert.equal(b.value, 33); assert.equal(b.unit, '%'); assert.deepEqual(b.prs, [1]);
    assert.equal(b.threshold, wth.secondRoundShareMax * 100); assert.equal(b.state, 'у нормі');
    assert.ok(b.parts.some((p) => p.includes('змін 3, безпека 1')));
    const hot = run(journal, facts.map((f) => ({ ...f, rounds: 1 })));
    assert.equal(by(hot, 'd24-second').state, 'вище порога');
  });
  it('Д-24: remarks by kind, defects after the merge, syncs per PR', () => {
    const bs = run();
    assert.equal(by(bs, 'd24-remarks').value, 9); assert.ok(by(bs, 'd24-remarks').parts.includes('inline: 2'));
    assert.equal(by(bs, 'd24-defects').value, 1); assert.deepEqual(by(bs, 'd24-defects').prs, [2]);
    assert.equal(by(bs, 'd24-syncs').value, 1); assert.equal(by(bs, 'd24-syncs').unit, 'шт на PR');
  });
  it('Д-24: a fact the cache lacks is «немає даних», not zero', () => {
    const f = facts.map(({ rounds, syncs, remarks, ...r }) => r);
    const bs = run(journal, f);
    for (const id of ['d24-second', 'd24-remarks', 'd24-syncs']) { assert.equal(by(bs, id).value, null, id); assert.equal(by(bs, id).state, L.NO_DATA, id); }
  });
});

describe('Д-25: the cost of rework', () => {
  it('Д-25: tokens of fixes and confirmations as a share of the PR tokens, the PRs with the most rework', () => {
    const b = by(run(), 'd25-rework');
    assert.equal(b.value, 27.3); // 30 000 of 110 000
    assert.deepEqual(b.prs, [2, 1]); assert.equal(b.threshold, wth.reworkShareMax * 100); assert.equal(b.state, 'у нормі');
    assert.equal(by(run(journal.map((r) => (r.pr === 3 ? { ...r, tokens: [tok('f', 400000)] } : r))), 'd25-rework').state, 'вище порога');
  });
  it('Д-25: the tokens of syncs are not in the journal and the block says so', () => {
    assert.ok(by(run(), 'd25-rework').parts.includes(`синхронізації: ${L.NO_DATA}`));
  });
  it('Д-25: no token records means «немає даних»', () => assert.equal(by(run([]), 'd25-rework').state, L.NO_DATA));
});

describe('D4 builders: bad input and purity', () => {
  it('a null, a string or a broken record in the journal or the facts does not throw', () => {
    const j = [null, 'x', 7, [], undefined, { kind: 'pr' }, { kind: 'pr', pr: 5, at: 'bad' }, ...journal];
    const f = [null, 3, { kind: 'gh-facts', pr: 1, createdAt: 'x', mergedAt: null }, ...facts];
    assert.doesNotThrow(() => run(j, f));
    assert.equal(by(run(j, f), 'd21-product').value, 25);
    assert.doesNotThrow(() => run(null, undefined));
  });
  it('the period comes from the passed date, not from the clock', () => {
    assert.equal(L.weekPrs({ now: NOW, journal, facts, days: 7 }).length, 3);
    assert.equal(L.weekPrs({ now: NOW - 10 * 864e5, journal, facts, days: 7 }).length, 0);
    assert.doesNotMatch(readFileSync(join(DIR, 'levels-lib.mjs'), 'utf8').replace(/^\s*\/\/.*$/gmu, ''), /Date\.now\(|new Date\(\)/u);
  });
  it('the week thresholds are read from the file; a missing key is an error', () => {
    assert.equal(wth.periodDays, 7);
    assert.throws(() => L.loadWeekThresholds({ week: { periodDays: 7 } }), /week\./u);
    assert.throws(() => L.loadWeekThresholds({}), /week\./u);
  });
  it('the CLI builds the week from the journal and the facts files, and without them says «немає даних»', () => {
    const d = mkdtempSync(join(tmpdir(), 'lw-'));
    writeFileSync(join(d, 'state.json'), JSON.stringify({ asOf: iso(NOW) }));
    writeFileSync(join(d, 'j.jsonl'), `${journal.map((r) => JSON.stringify(r)).join('\n')}\nnull\n{broken\n`);
    writeFileSync(join(d, 'f.jsonl'), facts.map((r) => JSON.stringify(r)).join('\n'));
    const go = (extra, out) => { execFileSync('node', [join(DIR, 'levels.mjs'), '--state', join(d, 'state.json'), '--out-dir', join(d, out), '--now', iso(NOW), ...extra], { cwd: d }); return JSON.parse(readFileSync(join(d, out, 'week.json'), 'utf8')); };
    assert.equal(by(go(['--journal', join(d, 'j.jsonl'), '--facts', join(d, 'f.jsonl')], 'a').blocks, 'd21-product').value, 25);
    assert.equal(by(go([], 'b').blocks, 'd21-product').state, L.NO_DATA);
  });
  it('the workflow gives the journal and the facts file to the builder and gains no permission', () => {
    const wf = readFileSync(join(ROOT, '.github', 'workflows', 'progress-dashboard.yml'), 'utf8');
    assert.match(wf, /levels\.mjs[^\n]*\\\n\s*--journal docs\/metrics\/token-report\.jsonl --facts docs\/metrics\/github-facts\.jsonl/u);
  });
});

describe('Д-57 for D4: only numbers and PR numbers are public', () => {
  const week = () => L.levelFile('week', { now: NOW, blocks: run() });
  it('every new field is on the public list and the built week passes', () => {
    assert.doesNotThrow(() => L.assertPublic({ week: week() }));
    assert.ok(L.PUBLIC_KEYS.block.includes('spread') && L.PUBLIC_KEYS.block.includes('parts'));
    const keys = new Set(run().flatMap((b) => Object.keys(b)));
    for (const k of keys) assert.ok(L.PUBLIC_KEYS.block.includes(k), k);
  });
  it('a journal or a facts record with text, e-mail or session ids does not reach the files', () => {
    const j = journal.map((r) => ({ ...r, title: 'Секрет a@b.test', session: 'sess-123', agentId: 'agent-9', text: '/home/user/x' }));
    const f = facts.map((r) => ({ ...r, body: 'review text ghp_abcdef123456', author: 'someone@x.test', files: ['apps/api/x.ts'], jobSec: { ci: 4 } }));
    const out = JSON.stringify(run(j, f));
    for (const bad of ['Секрет', 'a@b.test', 'sess-123', 'agent-9', '/home/user', 'ghp_', 'someone@x.test', 'apps/api']) assert.ok(!out.includes(bad), bad);
    assert.doesNotThrow(() => L.assertPublic({ week: L.levelFile('week', { now: NOW, blocks: run(j, f) }) }));
  });
  it('a planted forbidden string in the new fields is caught', () => {
    for (const k of ['spread', 'parts']) {
      const b = { ...run()[0], [k]: k === 'parts' ? ['a@b.test'] : 'a@b.test' };
      assert.ok(L.publicProblems({ week: L.levelFile('week', { now: NOW, blocks: [b] }) }).some((p) => p.includes('e-mail')), k);
    }
    assert.ok(L.publicProblems({ week: L.levelFile('week', { now: NOW, blocks: [{ ...run()[0], parts: [{ x: 1 }] }] }) }).some((p) => p.includes('nested')));
  });
});

describe('page: the «Тиждень» level draws the D4 rows', () => {
  it('the view model gives the lines and the missing value reads «немає даних»', () => {
    const f = L.levelFile('week', { now: NOW, blocks: run() });
    const v = viewModel('week', f, null, NOW);
    assert.equal(v.rows.length, 11);
    const second = v.rows.find((r) => r.title.startsWith('Частка PR з другим'));
    assert.ok(second.details.includes('PR #1') || second.details.some((d) => d === STR.prs([1])));
    assert.equal(v.rows.find((r) => r.title === 'Очікування ведучого').noData, true);
    assert.match(readFileSync(join(DIR, 'levels.html'), 'utf8'), /STR\.noData/u);
  });
});
