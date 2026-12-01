// PRC-01@PoC: --coverage counts a requirement with no «Функціональні вимоги» section by its criteria list once,
// and lists the slices no test names.
import test from 'node:test';
import assert from 'node:assert/strict';
import { itemsOf, itemsOfSlice } from '../lib/items.mjs';
import { renderCoverage } from '../lib/coverage.mjs';

const kinds = (lines) => itemsOf(lines).map((i) => `${i.kind}${i.n}`);

test('a card with no FR section counts its criteria list once, as AC (CMP-04 had 12 items for 6 criteria)', () => {
  const lines = ['# CMP-04 · Прапорець', '', '**Мета.** Як користувач, я хочу.', '', '**Критерії приймання**', '1. Перший.', '2. Другий.', '', '**Граничні випадки**', '- Випадок.'];
  assert.deepEqual(kinds(lines), ['AC1', 'AC2', 'EC1']);
});

test('a file with an FR section keeps FR and AC apart', () => {
  const lines = ['# X-01 · Х', '', '**Функціональні вимоги**', '1. Вимога.', '', '**Критерії приймання**', '1. Критерій.', '2. Ще.'];
  assert.deepEqual(kinds(lines), ['FR1', 'AC1', 'AC2']);
});

test('a first numbered list that is not the criteria stays FR when the file has no FR section', () => {
  const lines = ['# NFR-01 · Х', '', '**Мета.** Текст.', '', '1. Вимога один.', '2. Вимога два.', '', '**Критерії приймання**', '1. Критерій.'];
  assert.deepEqual(kinds(lines), ['FR1', 'FR2', 'AC1']);
});

test('a file with no criteria and no FR section keeps its first list as FR', () => {
  assert.deepEqual(kinds(['# D-01 · Х', '', '1. Один.', '2. Два.']), ['FR1', 'FR2']);
});

test('coverage lists the slices without tests with their totals', () => {
  const c = (covered, total) => ({ covered, total, missing: [] });
  const row = (sid, release, FR, AC, EC) => ({ sid, id: sid.split('@')[0], release, FR, AC, EC });
  const md = renderCoverage({
    mentions: 1,
    items: 1,
    unresolved: [],
    rows: [row('AAA-01@PoC', 'PoC', c(1, 2), c(0, 1), c(0, 0)), row('CMP-04@PoC', 'PoC', c(0, 0), c(0, 6), c(0, 1))],
  });
  const section = md.split('## Slices without tests')[1].split('## Mentions')[0];
  assert.match(section, /^ \(1\)/);
  assert.match(section, /\| CMP-04@PoC \| 0\/0 \| 0\/6 \| 0\/1 \|/);
  assert.doesNotMatch(section, /AAA-01/);
  assert.match(md, /## Slices with tests[\s\S]*\| AAA-01@PoC \|/);
});

test('coverage says so when every slice has a test', () => {
  const c = (covered, total) => ({ covered, total, missing: [] });
  const md = renderCoverage({ mentions: 1, items: 1, unresolved: [], rows: [{ sid: 'A-01@PoC', id: 'A-01', release: 'PoC', FR: c(1, 1), AC: c(0, 0), EC: c(0, 0) }] });
  assert.match(md, /## Slices without tests \(0\)\n\nNone\./);
});

// Owner decision 2026-12-01 (2а): legal, launch-gate and Definition-of-Done documents tests cannot check carry
// «**Пункти для тестів:** немає»; they have no items to count, so the board shows «немає пунктів для підрахунку».
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../index.mjs';
import { NO_ITEMS, ITEMS_NONE_MARKER, computeCoverage, danglingMentions } from '../lib/coverage.mjs';

test('PRC-01@PoC: a requirement marked «Пункти для тестів: немає» has no items, however many lists it has', () => {
  const view = ['# NFR-02@PoC · Х', '', '**Функціональні вимоги**', '1. А.', '', '**Критерії приймання**', '1. Б.', '', '**Граничні випадки**', '- В.'];
  const source = (extra) => ['# NFR-02 · Х', '', '**Реліз:** PoC · **Пріоритет:** M', '', ...extra, '**Мета.** Х.'];
  const slice = (src) => ({ feature: { doc: { lines: src } }, doc: { lines: view } });
  assert.deepEqual(itemsOfSlice(slice(source(['**Пункти для тестів:** немає', '']))), []);
  assert.deepEqual(itemsOfSlice(slice(source([]))).map((i) => `${i.kind}${i.n}`), ['FR1', 'AC1', 'EC1']);
  assert.ok(ITEMS_NONE_MARKER.test('**Пункти для тестів:** немає'));
});

test('PRC-01@PoC: NFR-02, NFR-18 and NFR-19 report NO_ITEMS in the PoC features; a mention of their items is reported', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'req-check-marker-'));
  const out = path.join(dir, 'coverage.json');
  assert.equal(main(['--root', new URL('../../../', import.meta.url).pathname, '--quiet', '--coverage-json', out], () => {}), 0);
  const json = JSON.parse(fs.readFileSync(out, 'utf8'));
  fs.rmSync(dir, { recursive: true, force: true });
  for (const id of ['NFR-02', 'NFR-18', 'NFR-19']) {
    const f = json.features.find((x) => x.id === id);
    assert.equal(f.items.total, 0, id);
    assert.equal(f.status, NO_ITEMS, id);
  }
});

test('PRC-01@PoC: a test that names an item of a requirement without test items is reported, not counted', () => {
  const feature = { id: 'NFR-02', doc: { lines: ['**Пункти для тестів:** немає'] }, slices: [] };
  const s = { sid: 'NFR-02@PoC', id: 'NFR-02', release: 'PoC', explicit: true, feature, doc: { lines: ['**Критерії приймання**', '1. Б.'], generated: null } };
  feature.slices.push(s);
  const model = { slices: new Map([[s.sid, s]]), features: new Map([['NFR-02', feature]]) };
  const cov = computeCoverage(model, [{ file: 'a.test.ts', line: 1, id: 'NFR-02', release: 'PoC', kind: 'AC', n: 1 }]);
  assert.deepEqual(danglingMentions(cov).map((m) => m.rule), ['mention-no-item']);
  assert.equal(cov.rows[0].AC.total, 0);
});
