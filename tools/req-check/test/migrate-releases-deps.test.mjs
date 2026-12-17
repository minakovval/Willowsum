// Створено: 2026-12-17
// The release migration script, the part that prepares the one big migration PR (PRC-02): «Залежить від» is
// re-resolved to the slice in effect (class A; `--reresolve-weak` for a later slice, class B), the journeys learn
// «Реліз етапу:» and the header row «| Реліз |», `--release-map` tolerates the keyed slices after `--write`.
// Synthetic trees only; never docs/.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { main as reqCheck } from '../index.mjs';
import { applyMigration, main, planMigration } from '../migrate-releases.mjs';

const PLAN = [
  '# Релізи',
  '',
  '| № | Ключ | Реліз | Що входить |',
  '| --- | --- | --- | --- |',
  '| 1 | poc | PoC | Перший |',
  '| 2 | accounts | Рахунки | Другий |',
  '| 3 | budget | Бюджет | Третій |',
  '| 4 | family | Родина | Четвертий |',
  '| 5 | cloud | Хмара | П’ятий |',
  '| — | — | До розбору | — |',
  '',
].join('\n');
const GEN = '> Згенеровано з [X.md](X.md) командою `node tools/req-check/index.mjs --views`. Не редагувати: змінюйте джерело.';

/** A requirement with the given slices (old values) and extra source lines per tag. */
function req(id, olds, sourceLines = []) {
  const dir = id.split('-')[0].toLowerCase();
  const file = (r) => `${r === 'PoC v2' ? 'poc-v2' : r.toLowerCase()}`;
  const files = {
    [`docs/requirements/${dir}/${id}.md`]: [
      `# ${id} · Синтетична`,
      '',
      `**Реліз:** ${olds.join('; ')} · **Пріоритет:** S`,
      '',
      '## Джерело зрізів',
      '',
      ...olds.map((o, i) => `[${i === olds.length - 1 ? '' : 'лише '}${o}] **Реліз:** ${o} · **Пріоритет:** S`),
      '',
      "**Зв'язки**",
      ...sourceLines,
      '',
    ].join('\n'),
  };
  for (const o of olds) files[`docs/requirements/${dir}/${id}.${file(o)}.md`] = `# ${id} · Синтетична\n${GEN}\n\n**Реліз:** ${o} · **Пріоритет:** S\n`;
  return files;
}

function makeTree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reldeps-'));
  for (const [rel, text] of Object.entries({ 'docs/plans/releases.md': PLAN, ...files })) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
}
const withDep = (files, file, line) => ({ ...files, [file]: `${files[file].trimEnd()}\n${line}\n` });
const changeOf = (plan, from) => plan.changes.find((c) => c.from === from);
const MAP = {
  slices: {
    'BUD-80@PoC v2': 'accounts',
    'BUD-80@MVP': 'family',
    'BUD-81@MVP': 'budget',
    'BUD-81@v1': 'family',
  },
};

test('class A: a dependency on a slice that is no longer the one in effect moves to the slice in effect', () => {
  let files = { ...req('BUD-80', ['PoC v2', 'MVP']), ...req('BUD-81', ['MVP', 'v1']) };
  files = withDep(files, 'docs/requirements/bud/BUD-80.mvp.md', 'Залежить від: BUD-81@MVP');
  const plan = planMigration(makeTree(files), MAP);
  const c = changeOf(plan, 'docs/requirements/bud/BUD-80.mvp.md');
  assert.match(c.text, /Залежить від: BUD-81@family$/mu);
  assert.doesNotMatch(c.text, /BUD-81@budget/u);
});

test('class A: a dependency on a later slice stays by default (that is the checker\'s call, not a mechanical one)', () => {
  let files = { ...req('BUD-80', ['PoC v2', 'MVP']), ...req('BUD-81', ['MVP', 'v1']) };
  files = withDep(files, 'docs/requirements/bud/BUD-80.poc-v2.md', 'Залежить від: BUD-81@v1');
  const c = changeOf(planMigration(makeTree(files), MAP), 'docs/requirements/bud/BUD-80.poc-v2.md');
  assert.match(c.text, /Залежить від: BUD-81@family$/mu);
});

test('class A: a source line whose slices need different slices in effect is split into one tagged line per list', () => {
  const files = { ...req('BUD-80', ['PoC v2', 'MVP'], ['- Залежить від: BUD-81@MVP']), ...req('BUD-81', ['MVP', 'v1']) };
  const c = changeOf(planMigration(makeTree(files), MAP), 'docs/requirements/bud/BUD-80.md');
  // accounts: no slice of BUD-81 is in effect, the ref is left; family: the slice in effect is v1 (family).
  assert.match(c.text, /^- \[лише accounts\] Залежить від: BUD-81@budget$/mu);
  assert.match(c.text, /^- \[family\] Залежить від: BUD-81@family$/mu);
  assert.doesNotMatch(c.text, /^- Залежить від:/mu);
});

test('class A: a line that already names the slice in effect is not touched, and a second run changes nothing', () => {
  let files = { ...req('BUD-80', ['PoC v2', 'MVP']), ...req('BUD-81', ['MVP', 'v1']) };
  files = withDep(files, 'docs/requirements/bud/BUD-80.mvp.md', 'Залежить від: BUD-81@v1');
  const root = makeTree(files);
  applyMigration(root, planMigration(root, MAP).changes);
  assert.match(fs.readFileSync(path.join(root, 'docs/requirements/bud/BUD-80.family.md'), 'utf8'), /Залежить від: BUD-81@family$/mu);
  assert.deepEqual(planMigration(root, MAP).changes, []);
});

test('--reresolve-weak: a dependency on a later slice moves to the earlier slice of that requirement; without the option it stays', () => {
  let files = { ...req('BUD-80', ['PoC v2', 'MVP']), ...req('BUD-82', ['PoC', 'MVP']) };
  files = withDep(files, 'docs/requirements/bud/BUD-80.poc-v2.md', 'Залежить від: BUD-82@MVP');
  const map = { slices: { ...MAP.slices, 'BUD-82@PoC': 'poc', 'BUD-82@MVP': 'budget' } };
  const root = makeTree(files);
  const from = 'docs/requirements/bud/BUD-80.poc-v2.md';
  assert.match(changeOf(planMigration(root, map), from).text, /Залежить від: BUD-82@budget$/mu);
  assert.match(changeOf(planMigration(root, map, { reresolve: 'weak' }), from).text, /Залежить від: BUD-82@poc$/mu);
});

test('--reresolve-weak is a CLI option and the usage names it', () => {
  const root = makeTree({ ...req('BUD-80', ['PoC v2', 'MVP']), 'map.json': JSON.stringify(MAP) });
  const out = [];
  assert.equal(main(['--map', path.join(root, 'map.json'), '--root', root, '--reresolve-weak'], { log: (l) => out.push(l), err: (l) => out.push(l) }), 0, out.join('\n'));
  const bad = [];
  main(['--nope'], { log: () => {}, err: (l) => bad.push(l) });
  assert.match(bad.join('\n'), /--reresolve-weak/u);
});

// Journeys.
const JOURNEY = [
  '# UJ-90 · Шлях',
  '',
  '| Параметр | Значення |',
  '| --- | --- |',
  '| Реліз | MVP (основа); v1 (решта — див. UJ-91) (сценарії шляху: MVP, v1) |',
  '',
  '### 1. Перший',
  '',
  '*Реліз етапу:* MVP.',
  '',
  '1. UC-BUD-1 · Один (MVP)',
  '1. UC-BUD-2 · Два (MVP)',
  '',
  '### 2. Другий',
  '',
  '*Реліз етапу:* v1.',
  '',
  '1. UC-BUD-2 · Два (v1)',
  '',
  '### 3. Третій',
  '',
  '*Реліз етапу:* v2.',
  '',
  '1. UC-BUD-2 · Два (MVP)',
  '',
  '### 4. Четвертий',
  '',
  '*Реліз етапу:* MVP, v1.',
  '',
  '1. UC-BUD-2 · Два (v1)',
  '',
].join('\n');

// UC-BUD-1 → BUD-80, UC-BUD-2 → BUD-81 and BUD-80 together (the scenario is whole at the latest of its requirements).
const USE_CASES = {
  'docs/ux/use-cases/UC-BUD.md': ['| UC | Назва | Актор | Реліз | Вимоги |', '| --- | --- | --- | --- | --- |', '| UC-BUD-1 | Один | Хтось | MVP | BUD-80 |', '| UC-BUD-2 | Два | Хтось | MVP | BUD-81, BUD-80 |', ''].join('\n'),
};

test('journeys: «Реліз етапу:» becomes the keys of the slices of its scenarios; the header row follows', () => {
  const files = { ...req('BUD-80', ['PoC v2', 'MVP']), ...req('BUD-81', ['MVP', 'v1']), 'docs/ux/journeys/UJ-90.md': JOURNEY, ...USE_CASES };
  const plan = planMigration(makeTree(files), MAP);
  const c = changeOf(plan, 'docs/ux/journeys/UJ-90.md');
  // stage 1: MVP → BUD-80@MVP family, BUD-81@MVP budget → the stage is whole at the latest, family
  assert.match(c.text, /### 1\. Перший\n\n\*Реліз етапу:\* family\.\n/u);
  assert.match(c.text, /### 2\. Другий\n\n\*Реліз етапу:\* family\.\n/u);
  assert.match(c.text, /^\| Реліз \| family \(основа\); family \(решта — див\. UJ-91\) \(сценарії шляху: family\) \|$/mu);
});

test('journeys: a stage value with no scenario of that release is listed as «Not recognised», never skipped', () => {
  const files = { ...req('BUD-80', ['PoC v2', 'MVP']), ...req('BUD-81', ['MVP', 'v1']), 'docs/ux/journeys/UJ-90.md': JOURNEY, ...USE_CASES };
  const plan = planMigration(makeTree(files), MAP);
  const c = changeOf(plan, 'docs/ux/journeys/UJ-90.md');
  assert.match(c.text, /\*Реліз етапу:\* v2\.$/mu, 'left as it was');
  assert.match(c.text, /\*Реліз етапу:\* MVP, v1\.$/mu, 'the stage with a token that has no scenario is left whole');
  const mine = plan.unrecognised.filter((u) => u.startsWith('docs/ux/journeys/UJ-90.md'));
  assert.equal(mine.length, 2, mine.join('\n'));
  assert.ok(mine.every((u) => /«Реліз етапу:»/u.test(u)));
  assert.ok(mine.some((u) => /:22: .*v2/u.test(u)), mine.join('\n'));
  assert.ok(mine.some((u) => /:28: .*MVP/u.test(u)), mine.join('\n'));
});

test('journeys: a header row whose value has no scenario of that release is listed too', () => {
  const j = JOURNEY.replace('MVP (основа); v1 (решта — див. UJ-91) (сценарії шляху: MVP, v1)', 'MVP (основа); v2 (решта) (сценарії шляху: MVP, v2)');
  const files = { ...req('BUD-80', ['PoC v2', 'MVP']), ...req('BUD-81', ['MVP', 'v1']), 'docs/ux/journeys/UJ-90.md': j, ...USE_CASES };
  const plan = planMigration(makeTree(files), MAP);
  assert.ok(plan.unrecognised.some((u) => /^docs\/ux\/journeys\/UJ-90\.md:5: «\| Реліз \|» .*v2/u.test(u)), plan.unrecognised.join('\n'));
  assert.match(changeOf(plan, 'docs/ux/journeys/UJ-90.md').text, /^\| Реліз \| MVP \(основа\); v2 \(решта\) \(сценарії шляху: MVP, v2\) \|$/mu);
});

// --release-map after --write.
const MIG_FILES = () => ({
  ...req('BUD-80', ['PoC v2', 'MVP']),
  ...req('BUD-81', ['MVP', 'v1']),
  ...Object.fromEntries(
    ['general'].map(() => ['docs/requirements/00-general.md', '### Релізи\n\n| Реліз | Зміст |\n| --- | --- |\n| PoC | Перший |\n\n## 0.5 Правила\n\n- **П-3.** Без назв релізів.\n']),
  ),
  'docs/requirements/release-map.json': JSON.stringify(MAP),
});

test('--release-map after --write: keyed slices are not «no such slice»; a map entry whose key no slice carries still is', () => {
  const root = makeTree(MIG_FILES());
  const before = [];
  const rcBefore = reqCheck(['--root', root, '--no-baseline', '--quiet', '--release-map'], (l) => before.push(l));
  assert.equal(rcBefore, 0, before.join('\n'));
  applyMigration(root, planMigration(root, MAP).changes);
  const after = [];
  const rc = reqCheck(['--root', root, '--no-baseline', '--quiet', '--release-map'], (l) => after.push(l));
  assert.doesNotMatch(after.join('\n'), /no such slice/u);
  assert.equal(rc, 0, after.join('\n'));
  const mapFile = path.join(root, 'docs/requirements/release-map.json');
  fs.writeFileSync(mapFile, JSON.stringify({ slices: { ...MAP.slices, 'BUD-81@v1': 'accounts' } }));
  const bad = [];
  assert.equal(reqCheck(['--root', root, '--no-baseline', '--quiet', '--release-map'], (l) => bad.push(l)), 1);
  assert.match(bad.join('\n'), /BUD-81@v1.*no such slice/u);
});
