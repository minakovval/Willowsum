// Створено: 2026-12-03
// PRC-02 (owner decision 2026-12-03, docs/decisions/log/2026-12-03-owner-sp-standard-and-tracking.md, «Сирі дані»,
// row history.json): schema 2 of the progress history — a stable item key (the fingerprint), the keys new at each
// commit, scope by release apart from coverage, the «не тестується» counter by type D1–D4, and scope changes (Δ items,
// reason, PR) apart from the progress. Schema-1 files still load. Offline: temporary files only, no network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { isPoint, isScopeChange, load, main, merge, pointOf, scopeChanges, SCHEMA } from '../history.mjs';
import { MODEL_RELEASES } from '../../req-check/lib/config.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const k = (id, n) => `${id}:${n.toString(16).padStart(16, '0')}`;
const v1 = (sha, at, pr, covered, poc = [covered, 1000]) => [sha, at, pr, covered, poc[0], poc[1]];
/** A coverage.json of req-check --coverage-json with the fields history.mjs reads. */
const cov = (sha, { distinct, releases, untestable = [], keys }) => ({
  sha: sha.repeat(40 / sha.length),
  distinct: { covered: distinct, mentions: distinct * 2 },
  releases: Object.entries(releases).map(([release, [covered, total]]) => ({ release, items: { covered, total } })),
  untestable: untestable.map(([release, byType]) => ({ release, total: Object.values(byType).reduce((a, n) => a + n, 0), byType })),
  ...(keys ? { itemKeys: keys } : {}),
});
const at = (h) => ({ subject: `PRC-02: x (#${100 + h})`, at: `2026-12-03T${String(h).padStart(2, '0')}:00:00Z` });

function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hist2-'));
  const w = (n, j) => { fs.writeFileSync(path.join(dir, n), typeof j === 'string' ? j : JSON.stringify(j)); return path.join(dir, n); };
  return { dir, w, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('PRC-02 (owner, 2026-12-03) history v2: a schema-1 file loads as schema 2 (read v1, write v2), the seed in the repository too', () => {
  const t = tmp();
  const seed = t.w('seed.json', { schema: 1, umbrella: { 5: 4 }, corrections: [4], points: [v1('aaaaaaaa', '2026-11-01T10:00:00Z', 1, 10, [10, 100]), v1('bbbbbbbb', '2026-11-01T11:00:00Z', 4, 12, [12, 98])] });
  const prev = t.w('prev.json', { schema: 1, points: [v1('aaaaaaaa', '2026-11-01T10:00:00Z', 1, 10, [10, 100]), v1('bbbbbbbb', '2026-11-01T11:00:00Z', 4, 12, [12, 98]), v1('cccccccc', '2026-11-02T10:00:00Z', 6, 15, [15, 101])] });
  const c = t.w('cov.json', cov('d', { distinct: 20, releases: { PoC: [18, 101], MVP: [2, 40] }, untestable: [['PoC', { D1: 2, D4: 1 }]], keys: [k('BUD-01', 2), k('BUD-01', 1)] }));
  const out = main(['--seed', seed, '--prev', prev, '--coverage', c, '--subject', 'BUD-1: x (#7)', '--at', '2026-11-03T10:00:00Z', '--out', path.join(t.dir, 'out.json')]);
  assert.equal(out.schema, SCHEMA);
  assert.equal(out.schema, 2);
  // The schema-1 points are kept as they were: six fields, no extension made up for them.
  assert.deepEqual(out.points.slice(0, 3), JSON.parse(fs.readFileSync(prev, 'utf8')).points);
  assert.deepEqual(out.umbrella, { 5: 4 });
  assert.deepEqual(out.corrections, [4]);
  out.points.forEach((p, i) => assert.ok(isPoint(p), `point ${i}`));
  // Written as schema 2 and read back by the next run.
  const written = JSON.parse(fs.readFileSync(path.join(t.dir, 'out.json'), 'utf8'));
  assert.deepEqual(written, out);
  assert.equal(load(written, 'prev').points.length, 4);
  // The repository's seed is schema 1 and loads.
  const repoSeed = load(JSON.parse(read('tools/progress-dashboard/history-seed.json')), 'seed');
  assert.equal(repoSeed.schema, 2);
  assert.ok(repoSeed.points.length > 300);
  // A schema the reader does not know is refused.
  assert.throws(() => load({ schema: 3, points: [] }, 'prev'), /schema 1 or 2/);
  t.done();
});

test('PRC-02 (owner, 2026-12-03) history v2: scope by release is kept apart from coverage; the «не тестується» counter by type D1–D4', () => {
  const p = pointOf(cov('e', { distinct: 30, releases: { PoC: [25, 120], 'PoC v2': [5, 60] }, untestable: [['PoC', { D1: 3, D2: 0, D3: 1 }], ['MVP', {}]] }), at(1));
  assert.deepEqual(p.slice(0, 6), ['eeeeeeee', '2026-12-03T01:00:00Z', 101, 30, 25, 120]);
  assert.deepEqual(p[6].scope, { PoC: 120, 'PoC v2': 60 });
  assert.deepEqual(p[6].covered, { PoC: 25, 'PoC v2': 5 });
  // Only releases and types with marked items; the count is per type, integers.
  assert.deepEqual(p[6].untestable, { PoC: { D1: 3, D2: 0, D3: 1 } });
  assert.deepEqual(Object.keys(pointOf(cov('e', { distinct: 1, releases: { PoC: [1, 9] }, untestable: [['PoC', { D4: 1, D1: 2 }]] }), at(1))[6].untestable.PoC), ['D1', 'D4']);
  // Without itemKeys (an older req-check) the keys are unknown, not empty.
  assert.equal(p[6].keys, undefined);
  // Counts are integers: a fraction, a negative number or a type outside D1–D4 is refused.
  assert.throws(() => pointOf(cov('e', { distinct: 30, releases: { PoC: [25, 120.5] } }), at(1)), /bad release/);
  assert.throws(() => pointOf(cov('e', { distinct: 30, releases: { PoC: [25, 120] }, untestable: [['PoC', { D5: 1 }]] }), at(1)), /не тестується/);
  assert.throws(() => pointOf(cov('e', { distinct: 30, releases: { PoC: [25, 120] }, untestable: [['PoC', { D1: 0.5 }]] }), at(1)), /не тестується/);
  assert.throws(() => pointOf(cov('e', { distinct: 30, releases: { PoC: [25, 120], 'PoC v9': [0, 1] } }), at(1)), /bad release/);
});

test('PRC-02 (#1020 broke the workflow) history v2: a release key of docs/plans/releases.md that req-check emits (`analytics`) is accepted next to the old slice releases; a malformed name is still refused', () => {
  // req-check --coverage-json iterates MODEL_RELEASES: the old slice releases, then the plan keys other than `poc`.
  assert.ok(MODEL_RELEASES.includes('analytics') && !MODEL_RELEASES.includes('poc'));
  const p = pointOf(cov('e', { distinct: 30, releases: { PoC: [25, 120], v2: [0, 7], analytics: [2, 13] }, untestable: [['analytics', { D2: 1 }]] }), at(1));
  assert.deepEqual(p[6].scope, { PoC: 120, v2: 7, analytics: 13 });
  assert.deepEqual(p[6].covered, { PoC: 25, v2: 0, analytics: 2 });
  assert.deepEqual(p[6].untestable, { analytics: { D2: 1 } });
  assert.ok(isPoint(p));
  // Every release the coverage JSON may emit is accepted.
  const all = Object.fromEntries(MODEL_RELEASES.map((r) => [r, [0, 1]]));
  assert.deepEqual(Object.keys(pointOf(cov('e', { distinct: 0, releases: all }), at(1))[6].scope), MODEL_RELEASES);
  // Malformed or unknown names stay refused: not a plan key, the key `poc` (the model names it «PoC»), markup.
  for (const bad of ['PoC v9', 'poc', 'Analytics', 'analytics ', '<img src=x onerror=alert(1)>', '__proto__', 'Сейф']) {
    assert.throws(() => pointOf(cov('e', { distinct: 1, releases: { PoC: [1, 9], [bad]: [0, 1] } }), at(1)), /bad release/, bad);
    assert.throws(() => pointOf(cov('e', { distinct: 1, releases: { PoC: [1, 9] }, untestable: [[bad, { D1: 1 }]] }), at(1)), /не тестується/, bad);
  }
  // Scope changes of a release key are derived and well formed; a forged release in a change is refused.
  const seed = load({ schema: 1, points: [v1('aaaaaaaa', '2026-12-01T00:00:00Z', 1, 5, [5, 100])] }, 'seed');
  let h = merge(seed, null, pointOf(cov('c', { distinct: 5, releases: { PoC: [5, 100], analytics: [0, 13] }, keys: [] }), at(1)));
  h = merge(seed, h, pointOf(cov('d', { distinct: 5, releases: { PoC: [5, 97], analytics: [0, 16] }, keys: [] }), at(2)));
  assert.deepEqual(h.scopeChanges.map((c) => [c.release, c.delta, c.reason]), [['PoC', -3, 'move'], ['analytics', 3, 'move']]);
  h.scopeChanges.forEach((c) => assert.ok(isScopeChange(c), JSON.stringify(c)));
  assert.equal(isScopeChange({ ...h.scopeChanges[1], release: 'PoC v9' }), false);
  // A published history whose points carry a release key loads again (the next run reads it as --prev).
  assert.equal(load(JSON.parse(JSON.stringify(h)), 'prev').points.length, h.points.length);
});

test('PRC-02 (owner, 2026-12-03) history v2: the stable item key is the fingerprint; each point lists only the keys first covered at it, the first one is the baseline', () => {
  const seed = load({ schema: 1, points: [v1('aaaaaaaa', '2026-12-03T00:00:00Z', 1, 2, [2, 10])] }, 'seed');
  const releases = { PoC: [3, 10] };
  let h = merge(seed, null, pointOf(cov('b', { distinct: 3, releases, keys: [k('ACC-01', 3), k('ACC-01', 1), k('BUD-16', 2)] }), at(1)));
  // No point before has keys: every covered key, sorted, marked as the baseline (not «3 new items at this commit»).
  assert.deepEqual(h.points[1][6].keys, [k('ACC-01', 1), k('ACC-01', 3), k('BUD-16', 2)]);
  assert.equal(h.points[1][6].baseline, true);
  // Next merge: one item reworded (new fingerprint) and one new item; a renumbered item has the same key, so not new.
  h = merge(seed, h, pointOf(cov('c', { distinct: 4, releases: { PoC: [4, 10] }, keys: [k('ACC-01', 1), k('ACC-01', 3), k('BUD-16', 9), k('FLW-19', 4)] }), at(2)));
  assert.deepEqual(h.points[2][6].keys, [k('BUD-16', 9), k('FLW-19', 4)]);
  assert.equal(h.points[2][6].baseline, undefined);
  // A key covered before, dropped and covered again is not new; nothing new is an empty list.
  h = merge(seed, h, pointOf(cov('d', { distinct: 4, releases: { PoC: [4, 10] }, keys: [k('ACC-01', 1), k('BUD-16', 2), k('BUD-16', 9), k('FLW-19', 4)] }), at(3)));
  assert.deepEqual(h.points[3][6].keys, []);
  // The same commit again: no second point.
  assert.equal(merge(seed, h, pointOf(cov('d', { distinct: 4, releases, keys: [] }), at(3))).points.length, 4);
  // The union of the keys of all points is every key ever covered, each once.
  const all = h.points.flatMap((p) => p[6]?.keys ?? []);
  assert.equal(new Set(all).size, all.length);
});

test('PRC-02 (owner, 2026-12-03) history v2: scope changes — Δ items, reason, PR — are kept apart from the progress', () => {
  const seed = load({ schema: 1, points: [v1('aaaaaaaa', '2026-12-01T00:00:00Z', 1, 5, [5, 100]), v1('bbbbbbbb', '2026-12-01T01:00:00Z', 2, 6, [6, 104])] }, 'seed');
  const step = (h, sha, hour, releases, untestable) => merge(seed, h, pointOf(cov(sha, { distinct: 6, releases, untestable, keys: [] }), at(hour)));
  let h = step(null, 'c', 1, { PoC: [6, 104], MVP: [0, 50] }, [['PoC', { D1: 1 }]]); // schema 1 → 2: only PoC compared, unchanged
  h = step(h, 'd', 2, { PoC: [6, 102], MVP: [0, 50] }, [['PoC', { D1: 2, D4: 1 }]]); // 2 items marked «не тестується»
  h = step(h, 'e', 3, { PoC: [6, 99], MVP: [0, 53] }, [['PoC', { D1: 2, D4: 1 }]]); // 3 items moved PoC → MVP
  h = step(h, 'f', 4, { PoC: [6, 109], MVP: [0, 53] }, [['PoC', { D1: 2, D4: 1 }]]); // 10 items added to the requirements
  assert.deepEqual(h.scopeChanges, [
    { commit: 'bbbbbbbb', at: '2026-12-01T01:00:00Z', pr: 2, release: 'PoC', delta: 4, reason: 'unknown' },
    { commit: 'dddddddd', at: '2026-12-03T02:00:00Z', pr: 102, release: 'PoC', delta: -2, reason: 'untestable' },
    { commit: 'eeeeeeee', at: '2026-12-03T03:00:00Z', pr: 103, release: 'PoC', delta: -3, reason: 'move' },
    { commit: 'eeeeeeee', at: '2026-12-03T03:00:00Z', pr: 103, release: 'MVP', delta: 3, reason: 'move' },
    { commit: 'ffffffff', at: '2026-12-03T04:00:00Z', pr: 104, release: 'PoC', delta: 10, reason: 'requirements' },
  ]);
  h.scopeChanges.forEach((c) => assert.ok(isScopeChange(c) && Number.isInteger(c.delta), JSON.stringify(c)));
  // The progress is untouched by a scope change: the covered count stays where it was.
  assert.deepEqual(h.points.map((p) => p[3]), [5, 6, 6, 6, 6, 6]);
  // Derived from the points every run: a published list is never carried over.
  assert.deepEqual(scopeChanges(h.points), h.scopeChanges);
  assert.equal(isScopeChange({ ...h.scopeChanges[0], delta: 0.5 }), false);
  assert.equal(isScopeChange({ ...h.scopeChanges[0], reason: '<img src=x onerror=alert(1)>' }), false);
});

test('PRC-02 (owner, 2026-12-03) history v2: a published history with a forged extension is skipped as a whole, with a warning', () => {
  const t = tmp();
  const seed = t.w('seed.json', { schema: 1, points: [v1('aaaaaaaa', '2026-11-01T10:00:00Z', 1, 10)] });
  const c = t.w('cov.json', cov('d', { distinct: 20, releases: { PoC: [18, 50] }, keys: [k('BUD-01', 1)] }));
  const ext = { scope: { PoC: 10 }, covered: { PoC: 10 }, untestable: {} };
  const forged = [
    { ...ext, keys: ['<b>BUD-01</b>:0000000000000001'] },
    { ...ext, scope: { __proto__: null, constructor: 1 } },
    JSON.parse('{"scope":{"__proto__":1},"covered":{},"untestable":{}}'),
    { ...ext, covered: { PoC: 10.5 } },
    { ...ext, covered: { PoC: 11 } },
    { ...ext, untestable: { PoC: { D9: 1 } } },
    { ...ext, keys: [k('BUD-01', 1), k('BUD-01', 1)] },
    { ...ext, baseline: true },
    { ...ext, note: 'x' },
  ];
  for (const [i, x] of forged.entries()) {
    const warnings = [];
    const prev = t.w(`prev${i}.json`, { schema: 2, points: [v1('aaaaaaaa', '2026-11-01T10:00:00Z', 1, 10), [...v1('cccccccc', '2026-11-02T10:00:00Z', 2, 10), x]] });
    const out = main(['--seed', seed, '--prev', prev, '--coverage', c, '--subject', 'x (#3)', '--at', '2026-11-03T10:00:00Z', '--out', path.join(t.dir, 'out.json')], { warn: (m) => warnings.push(m) });
    assert.deepEqual(out.points.map((p) => p[0]), ['aaaaaaaa', 'dddddddd'], `forged ${i}`);
    assert.match(warnings[0] ?? '', /published history skipped/, `forged ${i}`);
  }
  t.done();
});

test('PRC-02 (owner, 2026-12-03) history v2: the page reads schema 1 and schema 2 and still takes only the first six fields of a point', () => {
  const page = read('tools/progress-dashboard/index.html');
  const fn = /function checkHistory\(j\) \{[\s\S]*?\n  \}/.exec(page)[0];
  const ctx = {};
  vm.runInNewContext(`${fn};this.checkHistory = checkHistory;`, ctx);
  const p1 = v1('aaaaaaaa', '2026-11-01T10:00:00Z', 1, 10);
  const p2 = [...v1('bbbbbbbb', '2026-11-01T11:00:00Z', 2, 12), { scope: { PoC: 1000 }, covered: { PoC: 12 }, untestable: {}, keys: [] }];
  assert.ok(ctx.checkHistory({ schema: 1, points: [p1, v1('bbbbbbbb', '2026-11-01T11:00:00Z', 2, 12)] }));
  assert.ok(ctx.checkHistory({ schema: 2, points: [p1, p2], scopeChanges: [] }));
  assert.equal(ctx.checkHistory({ schema: 3, points: [p1, p2] }), false);
  assert.equal(ctx.checkHistory({ schema: 2, points: [p1, [...p2, 'extra']] }), false);
  // The calculation block maps a point by its first six fields only; the seventh is not rendered by this section.
  const lib = /<script id="eff-lib">([\s\S]*?)<\/script>/.exec(page)[1];
  assert.doesNotMatch(lib, /p\[6\]/);
});
