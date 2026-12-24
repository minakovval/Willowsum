// Створено: 2026-12-11
// PRC-02: the release main-flows (owner decision 2026-12-11, docs/plans/releases.md: № 2, before accounts) is built
// BEFORE the old slice value «PoC v2», not after MVP: the plan puts it right after poc, and the slices that migrate
// from the old values come after it. Synthetic inputs only; never writes under docs/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { releaseIndex, MODEL_RELEASES, SLICE_RELEASES, PLAN_RELEASE_KEYS } from '../lib/config.mjs';
import { buildModel } from '../lib/model.mjs';
import { corpus, card, slice, generalAndArc } from './helpers.mjs';

test('releaseIndex: main-flows is built after PoC and before PoC v2, MVP and every other plan key', () => {
  assert.ok(releaseIndex('PoC') < releaseIndex('main-flows'), 'after PoC');
  assert.ok(releaseIndex('main-flows') < releaseIndex('PoC v2'), 'before PoC v2');
  assert.ok(releaseIndex('main-flows') < releaseIndex('MVP'));
  assert.ok(releaseIndex('main-flows') < releaseIndex('accounts'));
  assert.equal(releaseIndex('poc'), 0);
});

test('releaseIndex: every release has its own index, in the order PoC, main-flows, cloud, admin, engine, the old values, the other plan keys', () => {
  const all = ['PoC', 'main-flows', 'cloud', 'admin', 'engine', ...SLICE_RELEASES.filter((r) => r !== 'PoC'), ...PLAN_RELEASE_KEYS.filter((k) => !['poc', 'main-flows', 'cloud', 'admin', 'engine'].includes(k))];
  const order = all.map(releaseIndex);
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.equal(new Set(order).size, order.length);
});

test('MODEL_RELEASES lists main-flows right after PoC', () => {
  assert.deepEqual(MODEL_RELEASES.slice(0, 6), ['PoC', 'main-flows', 'cloud', 'admin', 'engine', 'PoC v2']);
});

test('model: a card with slices PoC (old), main-flows (key) and PoC v2 (old) orders them PoC, main-flows, PoC v2', () => {
  const files = {
    ...generalAndArc(),
    'bud/BUD-16.md': card('BUD-16', ['PoC', 'main-flows', 'PoC v2']),
    'bud/BUD-16.poc.md': slice('BUD-16', 'PoC'),
    'bud/BUD-16.main-flows.md': slice('BUD-16', 'main-flows', { Розширює: ['BUD-16@PoC'] }),
    'bud/BUD-16.poc-v2.md': slice('BUD-16', 'PoC v2', { Розширює: ['BUD-16@main-flows'] }),
  };
  const f = buildModel(corpus(files)).features.get('BUD-16');
  assert.deepEqual(f.slices.map((s) => s.sid), ['BUD-16@PoC', 'BUD-16@main-flows', 'BUD-16@PoC v2']);
});

// --- migration: slices that already carry a key next to old-value slices -----------------------------------------

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main as migrate } from '../migrate-releases.mjs';

const GEN = '> Згенеровано з [BUD-90.md](BUD-90.md) командою `node tools/req-check/index.mjs --views`. Не редагувати: змінюйте джерело.';
const PLAN = ['# Релізи', '', '| № | Ключ | Реліз | Що входить |', '| --- | --- | --- | --- |', '| 1 | poc | PoC | Перший |', '| 2 | main-flows | Головні флоу | Другий |', '| 3 | accounts | Рахунки | Третій |', '| 4 | budget | Бюджет | Четвертий |', ''].join('\n');
const sliceFile = (r) => `# BUD-90 · Синтетична вимога\n${GEN}\n\n**Реліз:** ${r} · **Пріоритет:** S\n`;

function mixedTree() {
  const files = {
    'docs/plans/releases.md': PLAN,
    'docs/requirements/bud/BUD-90.md': [
      '# BUD-90 · Синтетична вимога', '', '**Реліз:** PoC; PoC v2; MVP; main-flows · **Пріоритет:** S', '',
      "**Зв'язки**", '- Зрізи: BUD-90@PoC, BUD-90@main-flows, BUD-90@PoC v2, BUD-90@MVP', '- Модуль: budget', '',
      '## Джерело зрізів', '',
      '[лише PoC] **Реліз:** PoC · **Пріоритет:** S', '[лише main-flows] **Реліз:** main-flows · **Пріоритет:** S',
      '[лише PoC v2] **Реліз:** PoC v2 · **Пріоритет:** S', '[MVP] **Реліз:** MVP · **Пріоритет:** S', '',
      '**Функціональні вимоги**',
      '#. [PoC–PoC v2] Спільна для PoC і PoC v2.', '#. [main-flows] Лише головні флоу.', '#. [лише PoC] Лише PoC.', '#. [PoC] Від PoC.', '#. [MVP] Лише MVP.', '',
    ].join('\n'),
    'docs/requirements/bud/BUD-90.poc.md': sliceFile('PoC'),
    'docs/requirements/bud/BUD-90.main-flows.md': sliceFile('main-flows'),
    'docs/requirements/bud/BUD-90.poc-v2.md': sliceFile('PoC v2'),
    'docs/requirements/bud/BUD-90.mvp.md': sliceFile('MVP'),
  };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'relkeys-mf-'));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
}

test('migrate-releases: a tree with a main-flows slice next to old-value slices keeps every tag on its own slices', () => {
  const root = mixedTree();
  const map = `${root}.map.json`;
  fs.writeFileSync(map, JSON.stringify({ slices: { 'BUD-90@PoC v2': 'accounts', 'BUD-90@MVP': 'budget' }, rules: {} }));
  const out = [];
  const code = migrate(['--root', root, '--map', map, '--write'], { log: (l) => out.push(l), err: (l) => out.push(l) });
  assert.equal(code, 0, out.join('\n'));
  const src = fs.readFileSync(path.join(root, 'docs/requirements/bud/BUD-90.md'), 'utf8');
  assert.match(src, /- Зрізи: BUD-90@poc, BUD-90@main-flows, BUD-90@accounts, BUD-90@budget/);
  // «PoC–PoC v2» skips main-flows, which sits between them: not a range «poc…accounts»
  assert.match(src, /^#\. \[лише poc, лише accounts\] Спільна для PoC і PoC v2\.$/mu);
  assert.match(src, /^#\. \[лише main-flows\] Лише головні флоу\.$/mu);
  assert.match(src, /^#\. \[лише poc\] Лише PoC\.$/mu);
  assert.match(src, /^#\. \[лише poc, accounts\] Від PoC\.$/mu); // main-flows is not in the old «PoC» set
  assert.match(src, /^#\. \[budget\] Лише MVP\.$/mu);
  const files = fs.readdirSync(path.join(root, 'docs/requirements/bud')).sort();
  assert.deepEqual(files, ['BUD-90.accounts.md', 'BUD-90.budget.md', 'BUD-90.main-flows.md', 'BUD-90.md', 'BUD-90.poc.md']);
  // a second run changes nothing
  const again = [];
  assert.equal(migrate(['--root', root, '--map', map, '--write'], { log: (l) => again.push(l), err: (l) => again.push(l) }), 0);
  assert.equal(fs.readFileSync(path.join(root, 'docs/requirements/bud/BUD-90.md'), 'utf8'), src);
});
