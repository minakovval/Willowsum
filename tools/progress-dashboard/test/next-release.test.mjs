// PRC-02 (owner decision 2026-12-04, option а): the progress page shows the next release «Рахунки і графіки» in a block
// of its own, from `next` of coverage.json, and the growth of its covered items over 7 days from history.json. The
// pure part of the page (<script id="next-lib">) runs here in node. Synthetic fixtures only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import vm from 'node:vm';

const ROOT = new URL('../../../', import.meta.url).pathname;
const PAGE = fs.readFileSync(path.join(ROOT, 'tools/progress-dashboard/index.html'), 'utf8');
const LIB = /<script id="next-lib">([\s\S]*?)<\/script>/.exec(PAGE)[1];
const N = (() => {
  const ctx = {};
  vm.runInNewContext(`${LIB};this.N = WillowsumNext;`, ctx);
  return ctx.N;
})();
const plain = (v) => JSON.parse(JSON.stringify(v));

const NEXT = {
  key: 'accounts', name: 'Рахунки і графіки', slice: 'PoC v2', slices: 2,
  FR: { covered: 3, total: 5 }, AC: { covered: 2, total: 4 }, EC: { covered: 0, total: 1 }, items: { covered: 5, total: 10 },
  features: [
    { id: 'FIN-02', title: 'Агрегація банків', block: 'money', items: { covered: 5, total: 8 }, status: 'у роботі' },
    { id: 'DS-99', title: 'Без пунктів', block: 'screens', items: { covered: 0, total: 0 }, status: 'немає пунктів для підрахунку' },
    { id: 'BAD-01', title: 'Невідомий статус', block: 'money', items: { covered: 1, total: 1 }, status: 'майже' },
  ],
};

describe('PRC-02 next release block: check', () => {
  it('keeps the numbers and the features with a known status, drops the rest', () => {
    const c = plain(N.check(NEXT));
    assert.equal(c.name, 'Рахунки і графіки');
    assert.equal(c.slice, 'PoC v2');
    assert.deepEqual(c.items, { covered: 5, total: 10 });
    assert.deepEqual(c.features.map((f) => f.id), ['FIN-02', 'DS-99']);
  });
  it('is null for a missing or broken `next`, so the page says «немає даних»', () => {
    assert.equal(N.check(undefined), null);
    assert.equal(N.check(null), null);
    assert.equal(N.check({ ...NEXT, items: { covered: 11, total: 10 } }), null);
    assert.equal(N.check({ ...NEXT, items: { covered: 0, total: 0 } }), null);
    assert.equal(N.check({ ...NEXT, FR: { covered: '3', total: 5 } }), null);
    assert.equal(N.check({ ...NEXT, slice: 7 }), null);
  });
});

const point = (at, covered) => ['0123abcd', at, null, 100, 90, 95, ...(covered === undefined ? [] : [{ scope: {}, covered, untestable: {} }])];

describe('PRC-02 next release block: trend from history.json', () => {
  it('is the newest count minus the count of the newest point at least 7 days older', () => {
    const h = { points: [
      point('2026-11-20T10:00:00Z', { 'PoC v2': 1400 }),
      point('2026-11-26T09:00:00Z', { 'PoC v2': 1450 }),
      point('2026-11-28T12:00:00Z', { 'PoC v2': 1470 }),
      point('2026-12-04T10:00:00Z', { 'PoC v2': 1506 }),
    ] };
    assert.deepEqual(plain(N.trend(h, 'PoC v2', 7)), { delta: 56, from: '2026-11-26T09:00:00Z', to: '2026-12-04T10:00:00Z', full: true });
  });
  it('falls back to the oldest point that has a count for the slice when none is 7 days old (schema-1 points, the key accounts after --move)', () => {
    const h = { points: [
      point('2026-11-20T10:00:00Z'),
      point('2026-12-03T16:00:00Z', { 'PoC v2': 1411 }),
      point('2026-12-04T10:00:00Z', { 'PoC v2': 1506 }),
    ] };
    assert.deepEqual(plain(N.trend(h, 'PoC v2', 7)), { delta: 95, from: '2026-12-03T16:00:00Z', to: '2026-12-04T10:00:00Z', full: false });
    const moved = { points: [point('2026-11-20T10:00:00Z', { 'PoC v2': 10 }), point('2026-12-02T10:00:00Z', { 'PoC v2': 5, accounts: 300 }), point('2026-12-04T10:00:00Z', { accounts: 320 })] };
    assert.deepEqual(plain(N.trend(moved, 'accounts', 7)), { delta: 20, from: '2026-12-02T10:00:00Z', to: '2026-12-04T10:00:00Z', full: false });
  });
  it('is null without an earlier point that has a count for the slice', () => {
    const now = point('2026-12-04T10:00:00Z', { 'PoC v2': 1506 });
    assert.equal(N.trend({ points: [point('2026-11-20T10:00:00Z'), now] }, 'PoC v2', 7), null);
    assert.equal(N.trend({ points: [point('2026-11-20T10:00:00Z', { 'PoC v2': 10 }), point('2026-12-04T10:00:00Z', { accounts: 20 })] }, 'accounts', 7), null);
    assert.equal(N.trend({ points: [point('2026-11-20T10:00:00Z', { 'PoC v2': 10 })] }, 'PoC v2', 7), null);
    assert.equal(N.trend({ points: [] }, 'PoC v2', 7), null);
    assert.equal(N.trend(null, 'PoC v2', 7), null);
  });
  it('can be negative when items left the slice', () => {
    const h = { points: [point('2026-11-20T10:00:00Z', { 'PoC v2': 1500 }), point('2026-12-04T10:00:00Z', { 'PoC v2': 1490 })] };
    assert.equal(N.trend(h, 'PoC v2', 7).delta, -10);
  });
});

describe('PRC-02 next release block: the page', () => {
  it('has its own section after «Що робиться зараз» and before the PoC feature list, which stays', () => {
    const next = PAGE.indexOf('<section aria-labelledby="h-next"');
    assert.ok(next > PAGE.indexOf('<section aria-labelledby="h-now">'));
    assert.ok(next < PAGE.indexOf('<section aria-labelledby="h-feat">'));
    assert.match(PAGE, /<h2 id="h-next">Реліз «Рахунки і графіки»<\/h2>/);
    assert.match(PAGE, /<h2 id="h-cov">Вимоги PoC покриті тестами<\/h2>/);
    assert.match(PAGE, /<h2 id="h-feat">Готовність функцій PoC<\/h2>/);
  });
  it('reads `next` from coverage.json and renders it with the PoC feature list code, as text only', () => {
    assert.match(PAGE, /next: WillowsumNext\.check\(j\.next\)/);
    assert.match(PAGE, /renderFeatureList\('nfeat', 'nfeatnote', n\.features,/);
    assert.match(PAGE, /renderFeatureList\('feat', 'featnote', coverage\.features, 'релізу PoC'\)/);
    const body = /function renderNext\(\) \{([\s\S]*?)\n {2}\}/.exec(PAGE)[1];
    assert.doesNotMatch(body, /innerHTML/);
  });
});
