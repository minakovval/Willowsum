// Створено: 2026-12-03
// The release plan (docs/plans/releases.md, owner 2026-12-03): the order of the release keys is the row order of its
// release table, read by req-check (`releaseIndex`) and tools/wave-notes. Synthetic tables only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { RELEASE_PLAN_PATH, parseReleasePlan, readReleasePlan, releaseIndex } from '../lib/release-plan.mjs';
import { main } from '../index.mjs';

const HEADER = '| № | Ключ | Реліз | Що входить | Пунктів (орієнтир) | SP | Хвиль (P50 / P80) |\n| --- | --- | --- | --- | --- | --- | --- |';
const row = (n, key, name = 'Назва', what = 'Що входить') => `| ${n} | ${key} | ${name} | ${what} | \\~100 | на підготовці | 1 |`;
const plan = (rows, { before = '# Релізи розробки\n\n## Релізи\n', after = '\n## Що додається до DoD\n\n| Від релізу | Що стає обов\'язковим |\n| --- | --- |\n| poc | Ширина 1280 |\n' } = {}) =>
  `${before}\n${HEADER}\n${rows.join('\n')}\n${after}`;

test('parseReleasePlan: the keys in row order; the «До розбору» row with key «—» is skipped; other tables are ignored', () => {
  const md = plan([row(1, 'poc', 'PoC'), row(2, 'accounts', 'Рахунки і графіки', 'Рахунки; чеки — лише файлом'), row(3, 'capital-1'), row(4, 'web-mobile'), row('—', '—', 'До розбору', 'пункт без релізу')]);
  assert.deepEqual(parseReleasePlan(md), ['poc', 'accounts', 'capital-1', 'web-mobile']);
});

test('parseReleasePlan: the order is the row order, not the alphabet', () => {
  assert.deepEqual(parseReleasePlan(plan([row(1, 'vault'), row(2, 'billing'), row(3, 'aggregators')])), ['vault', 'billing', 'aggregators']);
});

test('parseReleasePlan: an escaped pipe inside a cell is text, not a column', () => {
  assert.deepEqual(parseReleasePlan(plan([row(1, 'poc', 'PoC', 'a \\| b'), row(2, 'beta')])), ['poc', 'beta']);
});

test('parseReleasePlan: a malformed table is a clear error that names the line', () => {
  assert.throws(() => parseReleasePlan('# Релізи\n\nНемає таблиці.\n'), /no release table \(a header with «№» and «Ключ»\)/);
  assert.throws(() => parseReleasePlan(`${plan([row(1, 'poc')])}\n${plan([row(1, 'beta')])}`), /two release tables/);
  assert.throws(() => parseReleasePlan(plan([]).replace('| --- | --- | --- | --- | --- | --- | --- |\n', '')), /line \d+: the release table header is not followed by a separator row/);
  assert.throws(() => parseReleasePlan(plan([row(1, 'poc'), '| 2 | accounts | Рахунки |'])), /line \d+: 3 cells, the header has 7/);
  assert.throws(() => parseReleasePlan(plan([row(1, 'poc'), row(2, 'Accounts')])), /line \d+: key «Accounts» is not a latin key/);
  assert.throws(() => parseReleasePlan(plan([row(1, 'poc'), row(2, 'реліз')])), /line \d+: key «реліз» is not a latin key/);
  assert.throws(() => parseReleasePlan(plan([row(1, 'poc'), row(2, '')])), /line \d+: key «» is not a latin key/);
  assert.throws(() => parseReleasePlan(plan([row(1, 'poc'), row(2, 'poc')])), /line \d+: key «poc» appears twice/);
  assert.throws(() => parseReleasePlan(plan([row(1, 'poc'), row(3, 'beta')])), /line \d+: «№» is «3», expected 2 \(the number is the row order\)/);
  assert.throws(() => parseReleasePlan(plan([row(1, 'poc'), row('—', 'beta')])), /line \d+: «№» is «—», expected 2/);
  assert.throws(() => parseReleasePlan(plan([row('—', '—', 'До розбору')])), /the release table has no release key/);
  const noKeyColumn = plan([row(1, 'poc')]).replace('| № | Ключ |', '| № | Код |');
  assert.throws(() => parseReleasePlan(noKeyColumn), /no release table/);
});

test('releaseIndex: the position of a key in the plan; a key missing from the plan is an error', () => {
  const keys = ['poc', 'accounts', 'import'];
  assert.equal(releaseIndex('poc', keys), 0);
  assert.equal(releaseIndex('import', keys), 2);
  assert.throws(() => releaseIndex('vault', keys), /release key «vault» is not in docs\/plans\/releases\.md/);
  assert.throws(() => releaseIndex('—', keys), /is not in docs\/plans\/releases\.md/);
});

test('readReleasePlan and --releases: read docs/plans/releases.md under the root; the default check fails on a malformed plan', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-plan-'));
  try {
    assert.equal(RELEASE_PLAN_PATH, 'docs/plans/releases.md');
    assert.throws(() => readReleasePlan(root), /docs\/plans\/releases\.md: not found/);
    fs.mkdirSync(path.join(root, 'docs/plans'), { recursive: true });
    fs.mkdirSync(path.join(root, 'docs/requirements'), { recursive: true });
    fs.writeFileSync(path.join(root, RELEASE_PLAN_PATH), plan([row(1, 'poc'), row(2, 'accounts'), row('—', '—', 'До розбору')]));
    assert.deepEqual(readReleasePlan(root), ['poc', 'accounts']);
    const out = [];
    assert.equal(main(['--releases', '--root', root], (l) => out.push(l)), 0);
    assert.deepEqual(out, ['1 poc', '2 accounts']);
    fs.writeFileSync(path.join(root, RELEASE_PLAN_PATH), plan([row(1, 'poc'), row(2, 'poc')]));
    assert.throws(() => main(['--releases', '--root', root], () => {}), /docs\/plans\/releases\.md: line \d+: key «poc» appears twice/);
    assert.throws(() => main(['--root', root, '--no-baseline', '--quiet'], () => {}), /docs\/plans\/releases\.md: line \d+: key «poc» appears twice/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the repository plan: docs/plans/releases.md parses, starts with poc, and has 38 releases', () => {
  const keys = readReleasePlan(path.resolve(import.meta.dirname, '../../..'));
  assert.equal(keys.length, 38);
  assert.equal(keys[0], 'poc');
  assert.ok(releaseIndex('billing', keys) < releaseIndex('vault', keys));
  assert.ok(releaseIndex('cloud', keys) < releaseIndex('analytics', keys) && releaseIndex('analytics', keys) < releaseIndex('beta', keys));
  // 2026-12-16: shop-orders after import and family; the releases of the open slices after mobile-apps
  assert.ok(releaseIndex('family', keys) < releaseIndex('shop-orders', keys) && releaseIndex('shop-orders', keys) < releaseIndex('mobile-apps', keys));
  assert.ok(releaseIndex('billing-2', keys) < releaseIndex('mobile-apps', keys));
  // 2026-12-19 (owner): admin «Адмінка» right after cloud, before accounts and beta; 2026-12-24: engine between admin and accounts
  assert.ok(releaseIndex('cloud', keys) + 1 === releaseIndex('admin', keys) && releaseIndex('admin', keys) + 1 === releaseIndex('engine', keys));
  assert.ok(releaseIndex('engine', keys) + 1 === releaseIndex('accounts', keys));
  assert.equal(keys.at(-1), 'languages');
});
