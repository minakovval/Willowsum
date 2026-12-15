// Створено: 2026-12-12
// The migration map through the CLI (`--release-map`, `--show`) on a synthetic tree, with and without
// docs/requirements/release-map.json; and `readMap` of migrate-releases.mjs reads the fields `items` and `open`.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { main } from '../index.mjs';
import { readMap, Refusal } from '../migrate-releases.mjs';
import { card, generalAndArc, readme, slice } from './helpers.mjs';

const PLAN = ['# Релізи', '', '| № | Ключ | Реліз | Що входить |', '| --- | --- | --- | --- |', '| 1 | poc | PoC | Перший |', '| 2 | accounts | Рахунки | Другий |', '| 3 | family | Родина | Третій |', ''].join('\n');

function tree(map) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'relmap-cli-'));
  const files = {
    'docs/plans/releases.md': PLAN,
    ...Object.fromEntries(Object.entries(generalAndArc()).map(([k, v]) => [`docs/requirements/${k}`, v])),
    'docs/requirements/bud/README.md': readme('BUD', [['BUD-01', 'Назва', 'PoC v2; MVP', 'S']]),
    'docs/requirements/bud/BUD-01.md': card('BUD-01', ['PoC v2', 'MVP']),
    'docs/requirements/bud/BUD-01.poc-v2.md': slice('BUD-01', 'PoC v2'),
    'docs/requirements/bud/BUD-01.mvp.md': slice('BUD-01', 'MVP', { Розширює: ['BUD-01@PoC v2'] }),
  };
  if (map !== undefined) files['docs/requirements/release-map.json'] = JSON.stringify(map);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
}
const run = (root, ...args) => {
  const out = [];
  const code = main(['--root', root, '--no-baseline', '--quiet', ...args], (l) => out.push(l));
  return { code, out: out.join('\n') };
};

test('--release-map: no release-map.json is exit 1 with «not found»', () => {
  const r = run(tree(), '--release-map');
  assert.equal(r.code, 1);
  assert.match(r.out, /release-map\.json: not found/);
});

test('--release-map: a valid map is exit 0 with the counts; a typo in an item or a bad key is exit 1', () => {
  const ok = run(tree({ slices: { 'BUD-01@PoC v2': 'accounts', 'BUD-01@MVP': 'family' }, items: { 'BUD-01@MVP FR 1': 'accounts' } }), '--release-map'); // req-check-ignore-mention
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /Помилок карти немає/);
  assert.match(ok.out, /- BUD-01@MVP FR 1 → accounts/); // req-check-ignore-mention
  const typo = run(tree({ items: { 'BUD-01@MVP FR 9': 'accounts' } }), '--release-map'); // req-check-ignore-mention
  assert.equal(typo.code, 1);
  assert.match(typo.out, /has no item «FR 9»/); // req-check-ignore-mention
  const key = run(tree({ slices: { 'BUD-01@MVP': 'nowhere' } }), '--release-map');
  assert.equal(key.code, 1);
  assert.match(key.out, /«nowhere» is not in the plan/);
});

test('--show prints «Реліз плану:» with the map, without it, and for an open slice', () => {
  const withMap = tree({ slices: { 'BUD-01@PoC v2': 'accounts' }, open: { 'BUD-01@MVP': 'питання власнику' } });
  assert.match(run(withMap, '--show', 'BUD-01@PoC v2').out, /^Реліз плану: accounts \(карта міграції\)/m);
  assert.match(run(withMap, '--show', 'BUD-01@MVP').out, /^Реліз плану: не визначено — питання власнику/m);
  assert.match(run(tree(), '--show', 'BUD-01@MVP').out, /^Реліз плану: не визначено \(немає в карті міграції\)/m);
});

test('readMap accepts the fields «items» and «open» (and «$comment») next to slices and rules', () => {
  const plan = { keys: ['poc', 'accounts', 'family'] };
  const m = readMap({ $comment: 'x', slices: { 'BUD-01@MVP': 'family' }, items: { 'BUD-02@MVP FR 1': 'accounts' }, open: { 'BUD-03@v1': 'note' } }, plan); // req-check-ignore-mention
  assert.equal(m.slices.get('BUD-01@MVP'), 'family');
  assert.throws(() => readMap({ other: {} }, plan), Refusal);
});
