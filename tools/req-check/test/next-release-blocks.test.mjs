// PRC-02 (owner decision 2026-12-04, option а): the progress page has a block of its own for the next release
// «Рахунки і графіки» (key `accounts`), computed in the same --coverage-json run as the PoC; its features are grouped
// by the PoC blocks, plus `next.ids` of tools/progress-dashboard/blocks.json for the IDs the PoC blocks do not have.
// Synthetic rows for the unit tests; the repository test reads the real requirement tree.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assignNextBlocks, nextReleaseSummary, coverageSummary, NO_ITEMS } from '../lib/coverage.mjs';
import { main } from '../index.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/progress-dashboard/blocks.json'), 'utf8'));

const n = (covered, total) => ({ covered, total, missing: [] });
const row = (id, release, fr, ac, ec) => ({ id, sid: `${id}@${release}`, release, FR: n(...fr), AC: n(...ac), EC: n(...ec) });
const CONFIG = {
  blocks: [{ id: 'money', name: 'Гроші', ids: ['FIN-01'] }, { id: 'data', name: 'Дані і графіки', ids: ['CHT-01'] }],
  next: { key: 'accounts', name: 'Рахунки і графіки', slices: ['accounts', 'PoC v2'], ids: { data: ['CHT-02'], money: ['FIN-02'] } },
};
const meta = (blocks = CONFIG) => ({ titles: new Map([['FIN-01', 'Рахунки'], ['CHT-02', 'Витрати проти бюджету']]), fingerprintErrors: new Map(), blocks });

test('PRC-02 next release: assignNextBlocks reuses the PoC block, then next.ids; reports unmapped, duplicated, stale IDs and unknown blocks', () => {
  const cfg = { blocks: CONFIG.blocks, next: { ids: { data: ['CHT-02', 'FIN-01', 'OLD-01'], money: ['CHT-02'], nope: ['X-09'] } } };
  const r = assignNextBlocks(cfg, ['FIN-01', 'CHT-02', 'X-04', 'X-09']);
  assert.equal(r.block.get('FIN-01'), 'money');
  assert.equal(r.block.get('CHT-02'), 'data');
  assert.equal(r.block.get('X-09'), 'nope');
  assert.deepEqual(r.unmapped, ['X-04']);
  assert.deepEqual(r.duplicated.sort(), ['CHT-02', 'FIN-01']);
  assert.deepEqual(r.stale, ['OLD-01']);
  assert.deepEqual(r.unknownBlocks, ['nope']);
});

test('PRC-02 next release: totals, statuses and blocks of the «PoC v2» slice while no requirement carries the key accounts', () => {
  const cov = { rows: [
    row('FIN-01', 'PoC', [5, 5], [3, 3], [0, 0]),
    row('FIN-01', 'PoC v2', [2, 4], [1, 2], [0, 1]),
    row('CHT-02', 'PoC v2', [3, 3], [2, 2], [1, 1]),
    row('FIN-02', 'PoC v2', [0, 2], [0, 1], [0, 0]),
    row('DS-99', 'PoC v2', [0, 0], [0, 0], [0, 0]),
    row('FIN-09', 'MVP', [0, 9], [0, 9], [0, 9]),
  ] };
  const s = nextReleaseSummary(cov, meta());
  assert.equal(s.key, 'accounts');
  assert.equal(s.name, 'Рахунки і графіки');
  assert.equal(s.slice, 'PoC v2');
  assert.equal(s.slices, 4);
  assert.deepEqual(s.FR, { covered: 5, total: 9 });
  assert.deepEqual(s.AC, { covered: 3, total: 5 });
  assert.deepEqual(s.EC, { covered: 1, total: 2 });
  assert.deepEqual(s.items, { covered: 9, total: 16 });
  const by = Object.fromEntries(s.features.map((f) => [f.id, f]));
  assert.deepEqual(Object.keys(by), ['FIN-01', 'CHT-02', 'FIN-02', 'DS-99']);
  assert.equal(by['FIN-01'].status, 'у роботі');
  assert.equal(by['FIN-01'].block, 'money');
  assert.equal(by['FIN-01'].title, 'Рахунки');
  assert.equal(by['CHT-02'].status, 'готово');
  assert.equal(by['CHT-02'].block, 'data');
  assert.equal(by['FIN-02'].status, 'не почато');
  assert.equal(by['FIN-02'].block, 'money');
  assert.equal(by['DS-99'].status, NO_ITEMS);
  assert.equal(by['DS-99'].block, 'other');
});

test('PRC-02 next release: the key accounts wins over «PoC v2» once the --move batch has tagged requirements with it', () => {
  const cov = { rows: [row('FIN-02', 'PoC v2', [0, 7], [0, 7], [0, 0]), row('CHT-02', 'accounts', [1, 2], [0, 1], [0, 0])] };
  const s = nextReleaseSummary(cov, meta());
  assert.equal(s.slice, 'accounts');
  assert.deepEqual(s.items, { covered: 1, total: 3 });
  assert.deepEqual(s.features.map((f) => f.id), ['CHT-02']);
});

test('PRC-02 next release: null without `next` in the config or without requirements in its slices; coverageSummary carries it', () => {
  const cov = { rows: [row('FIN-01', 'PoC', [1, 1], [1, 1], [0, 0])], items: 2, mentions: 2, itemKeys: [] };
  assert.equal(nextReleaseSummary(cov, meta({ blocks: CONFIG.blocks })), null);
  assert.equal(nextReleaseSummary(cov, meta()), null);
  assert.equal(coverageSummary(cov, { features: meta() }).next, null);
  assert.equal(coverageSummary(cov).next, undefined);
  const cov2 = { ...cov, rows: [...cov.rows, row('FIN-02', 'PoC v2', [1, 2], [0, 0], [0, 0])] };
  assert.equal(coverageSummary(cov2, { features: meta() }).next.items.covered, 1);
});

test('PRC-02 next release: every requirement of its slice in the repository is in exactly one block of tools/progress-dashboard/blocks.json', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'req-check-next-'));
  const out = path.join(dir, 'coverage.json');
  assert.equal(main(['--root', ROOT, '--quiet', '--coverage-json', out], () => {}), 0);
  const json = JSON.parse(fs.readFileSync(out, 'utf8'));
  fs.rmSync(dir, { recursive: true, force: true });
  assert.ok(json.next, 'blocks.json `next` names a slice that has requirements');
  assert.equal(json.next.key, 'accounts');
  assert.ok(config.next.slices.includes(json.next.slice));
  const r = assignNextBlocks(config, json.next.features.map((f) => f.id));
  assert.deepEqual(r.unmapped, [], 'add each unmapped requirement of the next release to one block in blocks.json `next.ids`');
  assert.deepEqual(r.duplicated, [], 'next.ids holds only IDs that no PoC block and no other next.ids block has');
  assert.deepEqual(r.stale, [], 'remove from next.ids the requirements that are not in the next release any more');
  assert.deepEqual(r.unknownBlocks, [], 'next.ids keys are PoC block IDs');
  assert.ok(json.next.features.every((f) => f.block !== 'other'));
  const rel = json.releases.find((x) => x.release === json.next.slice);
  assert.deepEqual(json.next.items, rel.items, 'the same numbers as the release row of the coverage JSON');
  for (const f of json.next.features) {
    if (f.items.total === 0) assert.equal(f.status, NO_ITEMS, f.id);
    else assert.ok(['готово', 'у роботі', 'не почато'].includes(f.status), f.id);
  }
});
