// Оновлено: 2026-12-03 (А2: events.json схеми 2; В: history.json схеми 2)
// PRC-02 (owner decision 2026-11-28, docs/decisions/log/2026-11-28-owner-dashboard-token-efficiency.md): the progress
// page showed the price of a requirement item. D7 removed that page and its calculation block; history.mjs is the CI step that
// appends a point per merge and events.json is still an input of token-report.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { isPoint, main, merge, pointOf, prOf } from '../history.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const pt = (sha, at, pr, covered, poc = [covered, 1000]) => [sha, at, pr, covered, poc[0], poc[1]];

// #775 (2026-11-28) changed the #180 tables: «PR» gained cache write and input and lost subagent_tokens, «Сесії» has
// three cache read columns. The archive keeps the old layout, so every table is read by its own header.
// Review 2026-11-28, A1: models are priced differently; the page weighs cache read by the model price relative to Opus.
// Review 2026-11-28, A2 and A4: ranges of PRs, the lead's own tokens, a session whose usage leaves the agents out.
const series = (n, type, at0, items, w) => Array.from({ length: n }, (_, i) => ({ pr: at0 + i, at: new Date(Date.UTC(2026, 10, 1) + (at0 + i) * 36e5).toISOString(), type, items, w, cr: w }));

// Review 2026-11-28, A3: actions merged close together cannot be told apart; a change inside the noise is marked.
test('PRC-02 (owner, 2026-11-28): the seed history and the actions in the repository are well formed', () => {
  const seed = JSON.parse(read('tools/progress-dashboard/history-seed.json'));
  assert.equal(seed.schema, 1);
  assert.ok(seed.points.length > 300);
  seed.points.forEach((p, i) => assert.ok(isPoint(p), `point ${i}`));
  assert.equal(new Set(seed.points.map((p) => p[0])).size, seed.points.length);
  const onMain = new Set(seed.points.map((p) => p[2]));
  for (const [child, parent] of Object.entries(seed.umbrella)) assert.ok(onMain.has(parent) && !onMain.has(Number(child)), `${child} → ${parent}`);
  const { events } = JSON.parse(read('tools/progress-dashboard/events.json'));
  for (const e of events) {
    assert.ok(!Number.isNaN(Date.parse(e.at)) && Number.isInteger(e.pr) && e.category && e.label && e.effect, JSON.stringify(e));
    for (const f of e.source.split(/;\s*/)) assert.ok(fs.existsSync(path.join(ROOT, 'docs/decisions/log', f)), f);
  }
});

test('PRC-02 (А2, 2026-12-03): events.json schema 2 — process versions, SP-price effect and exclusions are well formed', () => {
  const j = JSON.parse(read('tools/progress-dashboard/events.json'));
  assert.equal(j.schema, 2);
  const day = /^\d{4}-\d{2}-\d{2}$/;
  for (const e of j.events) {
    if (e.process !== undefined) assert.ok(typeof e.process === 'string' && e.process && typeof e.spEffect === 'string', JSON.stringify(e));
    if (e.exclude !== undefined && e.exclude !== true) {
      const x = e.exclude;
      assert.ok(x && day.test(x.from) && day.test(x.to) && x.from <= x.to && typeof x.reason === 'string' && x.reason, JSON.stringify(e));
    }
  }
  assert.ok(j.events.some((e) => e.process === '1'), 'the first process version');
});

test('PRC-02 (owner, 2026-11-28): history.mjs appends this commit after the published points, once, and skips a broken published file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hist-'));
  const w = (n, j) => { fs.writeFileSync(path.join(dir, n), typeof j === 'string' ? j : JSON.stringify(j)); return path.join(dir, n); };
  const seed = w('seed.json', { schema: 1, umbrella: { 5: 4 }, points: [pt('aaaaaaaa', '2026-11-01T10:00:00Z', 1, 10), pt('bbbbbbbb', '2026-11-01T11:00:00Z', 4, 12)] });
  const prev = w('prev.json', { schema: 1, points: [pt('aaaaaaaa', '2026-11-01T10:00:00Z', 1, 10), pt('bbbbbbbb', '2026-11-01T11:00:00Z', 4, 12), pt('cccccccc', '2026-11-02T10:00:00Z', 6, 15)] });
  const cov = w('cov.json', { sha: 'd'.repeat(40), distinct: { covered: 20, mentions: 30 }, releases: [{ release: 'PoC', items: { covered: 18, total: 50 } }] });
  const args = (p) => ['--seed', seed, ...(p ? ['--prev', p] : []), '--coverage', cov, '--subject', 'BUD-1: x (#7)', '--at', '2026-11-03T10:00:00+01:00', '--out', path.join(dir, 'out.json')];
  const out = main(args(prev));
  assert.deepEqual(out.points.map((p) => p[0]), ['aaaaaaaa', 'bbbbbbbb', 'cccccccc', 'dddddddd']);
  // Schema 2 (owner, 2026-12-03) keeps the six fields of schema 1 and adds the seventh (test/history-v2.test.mjs).
  assert.deepEqual(out.points[3].slice(0, 6), ['dddddddd', '2026-11-03T09:00:00Z', 7, 20, 18, 50]);
  assert.deepEqual(out.umbrella, { 5: 4 });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'out.json'), 'utf8')), out);
  // Run again on the same commit: no second point.
  assert.equal(merge(JSON.parse(fs.readFileSync(seed)), out, out.points[3]).points.length, 4);
  const warnings = [];
  const broken = main(args(w('bad.json', '{"schema":1,"points":[["zz"]]}')), { warn: (m) => warnings.push(m) });
  assert.deepEqual(broken.points.map((p) => p[0]), ['aaaaaaaa', 'bbbbbbbb', 'dddddddd']);
  assert.match(warnings[0], /published history skipped/);
  assert.equal(prOf('PRC-02: x (#12)'), 12);
  assert.equal(prOf('Merge branch main'), null);
  assert.throws(() => pointOf({ sha: 'd'.repeat(40), releases: [] }, { subject: '', at: '2026-11-03T10:00:00Z' }), /distinct/);
});
