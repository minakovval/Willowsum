// Створено: 2026-12-12
// The migration map «slice → plan release key» (lib/release-map.mjs, `--release-map`, `--show`): synthetic trees only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keyOfSlice, validateReleaseMap, describeKey, renderReleaseMap, TO_REVIEW } from '../lib/release-map.mjs';

const PLAN = ['poc', 'main-flows', 'accounts', 'import', 'family'];
// A slice with a view of two FR, one AC and one EC (items are read from its lines, as in the real model).
const LINES = ['# x', '', '**Функціональні вимоги**', '1. Перша.', '2. Друга.', '', '**Критерії приймання**', '1. **Given** a **When** b **Then** c.', '', '**Граничні випадки**', '- Випадок.', ''];
const sl = (id, release) => ({ id, release, sid: `${id}@${release}`, doc: { lines: LINES }, feature: { doc: { lines: [] } } });
const model = (...s) => ({ slices: new Map(s.map((x) => [x.sid, x])) });
const M = model(sl('BUD-01', 'PoC'), sl('BUD-01', 'PoC v2'), sl('BUD-01', 'MVP'), sl('IMP-08', 'main-flows'));

test('keyOfSlice: PoC is poc, a plan key stays, the map decides, the rest is open with its note', () => {
  const map = { slices: { 'BUD-01@PoC v2': 'accounts' }, open: { 'BUD-01@MVP': 'вибір між family і budget' } };
  assert.deepEqual(keyOfSlice(map, sl('BUD-01', 'PoC'), PLAN), { key: 'poc', status: 'poc' });
  assert.deepEqual(keyOfSlice(map, sl('IMP-08', 'main-flows'), PLAN), { key: 'main-flows', status: 'tree' });
  assert.deepEqual(keyOfSlice(map, sl('BUD-01', 'PoC v2'), PLAN), { key: 'accounts', status: 'decided' });
  const open = keyOfSlice(map, sl('BUD-01', 'MVP'), PLAN);
  assert.equal(open.key, null);
  assert.match(describeKey(open), /не визначено — вибір між family і budget/);
  assert.match(describeKey(keyOfSlice(null, sl('BUD-01', 'MVP'), PLAN)), /немає в карті міграції/);
});

test('keyOfSlice: «Сейф» is the MVP slice', () => {
  assert.equal(keyOfSlice({ slices: { 'BUD-01@MVP': 'family' } }, sl('BUD-01', 'Сейф'), PLAN).key, 'family');
});

test('validateReleaseMap: a valid map has no problems', () => {
  const map = { slices: { 'BUD-01@PoC v2': 'accounts', 'BUD-01@MVP': 'family' }, items: { 'BUD-01@MVP FR 1': 'import', 'BUD-01@MVP FR 2': TO_REVIEW } }; // req-check-ignore-mention
  assert.deepEqual(validateReleaseMap(map, PLAN, M), []);
});

test('validateReleaseMap: unknown field, key, slice, item, both decided and open, empty note', () => {
  const map = {
    extra: 1,
    slices: { 'BUD-01@PoC v2': 'nowhere', 'BUD-99@MVP': 'family', 'BUD-01@MVP': 'family' },
    items: { 'BUD-01@MVP FR 1': 'nowhere', 'BUD-01@MVP X': 'family' }, // req-check-ignore-mention
    open: { 'BUD-01@MVP': 'x', 'BUD-01@v1': '  ' },
  };
  const bad = validateReleaseMap(map, PLAN, M).join('\n');
  for (const re of [/unknown field «extra»/, /«nowhere» is not in the plan/, /BUD-99@MVP»: no such slice/, /not «<ID>@<old value> FR\|AC\|EC n»/, /both decided and open/, /BUD-01@v1»: no such slice/, /the note is empty/]) assert.match(bad, re);
});

test('validateReleaseMap: an item that the slice does not have (a typo) is a problem', () => {
  const ok = { items: { 'BUD-01@MVP FR 2': 'import', 'BUD-01@MVP AC 1': 'import', 'BUD-01@MVP EC 1': 'import' } }; // req-check-ignore-mention
  assert.deepEqual(validateReleaseMap(ok, PLAN, M), []);
  const typo = { items: { 'BUD-01@MVP FR 7': 'import', 'BUD-01@MVP AC 2': 'import', 'BUD-01@MVP EC 3': 'import' } }; // req-check-ignore-mention
  const bad = validateReleaseMap(typo, PLAN, M);
  assert.equal(bad.length, 3);
  assert.match(bad[0], /items «BUD-01@MVP FR 7»: the slice BUD-01@MVP has no item «FR 7»/); // req-check-ignore-mention
});

test('validateReleaseMap: slices of one requirement need distinct keys in plan order', () => {
  const same = { slices: { 'BUD-01@PoC v2': 'accounts', 'BUD-01@MVP': 'accounts' } };
  assert.match(validateReleaseMap(same, PLAN, M).join('\n'), /BUD-01: .* not in plan order with distinct keys/);
  const back = { slices: { 'BUD-01@PoC v2': 'family', 'BUD-01@MVP': 'accounts' } };
  assert.match(validateReleaseMap(back, PLAN, M).join('\n'), /not in plan order/);
});

test('renderReleaseMap: counts by old slice and status, open slices by module, items', () => {
  const md = renderReleaseMap({ slices: { 'BUD-01@PoC v2': 'accounts' }, items: { 'BUD-01@MVP FR 1': 'import' } }, PLAN, M, []); // req-check-ignore-mention
  assert.match(md, /\| MVP \| 0 \| 0 \| 0 \| 1 \|/);
  assert.match(md, /\| PoC v2 \| 0 \| 0 \| 1 \| 0 \|/);
  assert.match(md, /- BUD: MVP 1/);
  assert.match(md, /- BUD-01@MVP FR 1 → import/); // req-check-ignore-mention
  assert.match(md, /Помилок карти немає/);
});

test('validateReleaseMap: before a requirement is migrated, a map entry for a slice it does not have is «no such slice» even when another slice already carries that key', () => {
  // BUD-02 has an old MVP slice and a slice already keyed main-flows; it has no v1 slice.
  const pre = model(sl('BUD-02', 'MVP'), sl('BUD-02', 'main-flows'));
  assert.match(validateReleaseMap({ slices: { 'BUD-02@v1': 'main-flows' } }, PLAN, pre).join('\n'), /BUD-02@v1»: no such slice/);
  // After migrate-releases --write (no old value left on BUD-02) the old label is gone and the keyed slice holds it.
  const post = model(sl('BUD-02', 'main-flows'), sl('BUD-02', 'accounts'));
  assert.deepEqual(validateReleaseMap({ slices: { 'BUD-02@MVP': 'accounts' } }, PLAN, post), []);
  assert.match(validateReleaseMap({ slices: { 'BUD-02@MVP': 'family' } }, PLAN, post).join('\n'), /BUD-02@MVP»: no such slice/);
});
