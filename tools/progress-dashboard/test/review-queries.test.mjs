// АН-14 (A12): the reviewer's query set. Each test is named by the criterion it closes.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as L from '../levels-lib.mjs';
import * as Q from '../review-queries-lib.mjs';
import { costOf } from '../../token-report/records.mjs';
import { completenessThresholds } from '../../token-report/completeness.mjs';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..'), ROOT = join(DIR, '..', '..');
const raw = readFileSync(join(DIR, 'thresholds.json'), 'utf8');
const th = L.loadThresholds(raw), wth = L.loadWeekThresholds(raw), SIZE = Q.loadSampleSize(raw);
const NOW = new Date('2026-12-17T12:00:00Z'), H = 36e5, DAY = 864e5;
const iso = (ms) => new Date(ms).toISOString();
const dirsFile = JSON.parse(readFileSync(join(ROOT, 'docs', 'process', 'directions.json'), 'utf8'));
const prices = JSON.parse(readFileSync(join(ROOT, 'tools', 'token-report', 'prices.json'), 'utf8'));
const config = { ...JSON.parse(readFileSync(join(ROOT, 'tools', 'token-report', 'completeness.config.json'), 'utf8')), ...completenessThresholds(raw) };
const tok = (role, n) => ({ role, model: 'sonnet', input: 0, cacheWrite: 0, cacheRead: 0, output: n });
const prRec = (pr, ageDays, extra = {}) => ({ schema: 2, kind: 'pr', pr, at: iso(+NOW - ageDays * DAY), work: 'робота', dir: 'Сервер і дані', diff: { test: 50, src: 40, doc: 10, generated: 0 },
  tokens: [tok('a', 20000), tok('f', 10000)], days: [{ date: iso(+NOW - ageDays * DAY).slice(0, 10), input: 0, cacheWrite: 0, cacheRead: 0, output: 30000 }], ...extra });
// 14 PRs inside the week (numbers 101…114), one outside it.
const journal = [...Array.from({ length: 14 }, (_, i) => prRec(101 + i, 1 + (i % 5))), prRec(999, 40)];
const facts = journal.slice(0, 14).map((r) => ({ kind: 'gh-facts', pr: r.pr, createdAt: r.at, firstReviewAt: iso(Date.parse(r.at) + 2 * H), mergedAt: iso(Date.parse(r.at) + 10 * H),
  rounds: r.pr % 2, syncs: 0, conflicts: 0, ciRuns: 1, ciMin: 10, remarks: { ready: 1, changes: 0, security: 0, inline: 0 } }));
const rules = Object.fromEntries(Object.keys(config.rules).map((k) => [k, { pr: 7 }]));
const merged = (day) => ({ number: 7, epoch: Date.parse(`${day}T00:00:00Z`) / 1000, title: 'x (#7)' });
const input = { now: NOW, th, wth, records: journal, journal, facts, dirsFile, prices, costOf,
  completeness: { today: '2026-12-17', config: { ...config, rules }, prices, merged: [merged('2026-12-17')], registerText: 'Відкритих: 0\n', rulesChars: 1 } };

describe('АН-14: the same tables for the page and for the reviewer', () => {
  it('АН-14: the quality and time tables hold the values of the dashboard week blocks, from the same functions', () => {
    const page = L.weeklyData(input);
    const t = Q.reviewTables(input).tables;
    const fromTables = new Map([...t.quality.rows, ...t.time.rows].map((r) => [r[0], r]));
    const blocks = page.week;
    assert.equal(fromTables.size, blocks.length);
    for (const b of blocks) {
      const r = fromTables.get(b.title);
      assert.ok(r, b.id);
      assert.equal(r[1], b.value === null ? L.NO_DATA : `${b.value} ${b.unit}`.trim());
      assert.equal(r[2], `${b.have}/${b.of}`);
    }
    assert.equal(blocks.find((b) => b.id === 'd23-merge').value, 10); // a value, not only «немає даних»
  });
  it('АН-14: the directions table holds the week resource data of the page, the completeness table the level numbers (Д-6)', () => {
    const page = L.weeklyData(input);
    const week = page.resources.periods.find((p) => p.id === 'week');
    const t = Q.reviewTables(input).tables;
    const dirs = week.groups.flatMap((g) => g.directions);
    assert.ok(dirs.length > 0);
    for (const d of dirs) assert.ok(t.directions.rows.some((r) => r[1] === d.name && r[2] === d.tokens && r[4] === d.prs), d.name);
    const n = L.levelNumbers(page.week);
    assert.deepEqual(t.completeness.rows.slice(0, 3).map((r) => r[1]), [n.blocks, n.withValue, `${n.have}/${n.of}`]);
  });
  it('АН-14: the violations table lists the violations of the completeness check', () => {
    const bad = { ...input, completeness: { ...input.completeness, merged: [merged('2026-12-01')] } };
    const v = Q.reviewTables(bad).tables.violations;
    assert.ok(v.rows.some((r) => r[0] === 'lead-day'), JSON.stringify(v.rows));
    assert.equal(Q.reviewTables(input).tables.violations.rows.length, 0);
  });
  it('АН-14: the command prints every table and the sample from the repository files, and fails with a message on a bad --week', () => {
    const out = execFileSync('node', [join(DIR, 'review-queries.mjs'), '--week', '2026-12-11'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 });
    for (const t of Object.values(Q.reviewTables(input).tables)) assert.ok(out.includes(`## ${t.title}`), t.title);
    assert.match(out, /## Вибірка для ручної звірки \(до 10\)/u);
    const d = mkdtempSync(join(tmpdir(), 'a12-'));
    assert.throws(() => execFileSync('node', [join(DIR, 'review-queries.mjs'), '--week', 'вчора'], { cwd: d, encoding: 'utf8', stdio: 'pipe' }), (e) => e.status === 1 && /--week/u.test(e.stderr));
  });
});

describe('АН-14: the sample of records for the manual check', () => {
  const sample = () => Q.sampleRecords({ now: NOW, wth, journal, facts, n: SIZE });
  it('АН-14: at most the size of thresholds.json, only PRs of the week, the same on every run', () => {
    const s = sample();
    assert.equal(SIZE, 10);
    assert.equal(s.length, SIZE);
    const week = new Set(L.weekPrs({ now: NOW, journal, facts, days: wth.periodDays }).map((x) => x.pr));
    assert.equal(week.size, 14);
    for (const r of s) assert.ok(week.has(r.pr), String(r.pr));
    assert.ok(!s.some((r) => r.pr === 999));
    assert.deepEqual(s, sample());
    assert.deepEqual(s.map((r) => r.pr), s.map((r) => r.pr).sort((a, b) => a - b));
    assert.deepEqual(Q.sampleRecords({ now: NOW, wth, journal: journal.slice().reverse(), facts, n: SIZE }), s); // not by input order
  });
  it('АН-14: a week with fewer records than the size gives all of them; an empty week gives none', () => {
    assert.equal(Q.sampleRecords({ now: NOW, wth, journal: journal.slice(0, 3), facts, n: SIZE }).length, 3);
    assert.deepEqual(Q.sampleRecords({ now: NOW, wth, journal: [], facts: [], n: SIZE }), []);
  });
  it('АН-14: a bad sample size or week start is an error, not a silent default', () => {
    assert.throws(() => Q.loadSampleSize({ week: {} }), /reviewSample/u);
    assert.throws(() => Q.weekNow('2026-13-40', wth), /--week/u);
    assert.equal(Q.weekNow('2026-12-10', wth).toISOString(), '2026-12-17T00:00:00.000Z');
  });
});
