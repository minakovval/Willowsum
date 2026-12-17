// Створено: 2026-12-03
// The release migration script (owner decision 2026-12-03, standard of requirements, «Міграція на релізи»; hand-off
// PR (3)) on a synthetic tree: a fake requirements tree, a fake test file, a fingerprints file. Never on docs/.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { main, planMigration } from '../migrate-releases.mjs';

const GEN = '> Згенеровано з [BUD-90.md](BUD-90.md) командою `node tools/req-check/index.mjs --views`. Не редагувати: змінюйте джерело.';

const TREE = {
  'docs/plans/releases.md': [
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
  ].join('\n'),
  'docs/requirements/00-general.md': [
    '# Загальне',
    '',
    '### Релізи',
    '',
    '| Реліз | Зміст |',
    '| --- | --- |',
    '| PoC (веб) | Перший |',
    '',
    '## 0.5 Правила',
    '',
    '- **П-3.** Без назв релізів.',
    '- **П-7.** Щось діє з MVP.',
    '- **П-16.** Ширини від 360 px — з MVP; у v1 також застосунки.',
    '- **П-25.** У PoC лише світла тема; темна — з MVP, підключення банків — з PoC v2.',
    '  Друга мова — з MVP.',
    '',
  ].join('\n'),
  'docs/requirements/bud/BUD-90.md': [
    '# BUD-90 · Синтетична вимога',
    '',
    '**Реліз:** PoC (лише ліміти); PoC v2 (метод Flex; див. (v1-mobile)); MVP (ролі) · **Пріоритет:** S',
    '',
    "**Зв'язки**",
    '- Зрізи: BUD-90@PoC, BUD-90@PoC v2, BUD-90@MVP',
    '- Модуль: budget',
    '',
    '| Реліз | Зріз | Що змінюється |',
    '| --- | --- | --- |',
    '| PoC | [BUD-90.poc.md](BUD-90.poc.md) | Ліміти |',
    '| PoC v2 | [BUD-90.poc-v2.md](BUD-90.poc-v2.md) | Flex |',
    '| MVP | [BUD-90.mvp.md](BUD-90.mvp.md) | Ролі |',
    '',
    '## Джерело зрізів',
    '',
    '[лише PoC] **Реліз:** PoC · **Пріоритет:** S',
    '[лише PoC v2] **Реліз:** PoC v2 · **Пріоритет:** S',
    '[MVP] **Реліз:** MVP · **Пріоритет:** S',
    '',
    "**Зв'язки**",
    '- [PoC] Залежить від: BUD-91@PoC',
    '- [MVP] Розширює: BUD-91@v1',
    '',
    '**Функціональні вимоги**',
    '1. Ліміт категорії.',
    '#. [PoC–PoC v2] Без перенесення залишку.',
    '#. [PoC v2] Метод Flex.',
    '#. [MVP–PoC] Зламаний тег.',
    '- [ ] Не тег, а прапорець.',
    '',
  ].join('\n'),
  'docs/requirements/bud/BUD-90.poc.md': `# BUD-90 · Синтетична вимога\n${GEN}\n\n**Реліз:** PoC · **Пріоритет:** S\n\n1. Ліміт категорії.\n`,
  'docs/requirements/bud/BUD-90.poc-v2.md': `# BUD-90 · Синтетична вимога\n${GEN}\n\n**Реліз:** PoC v2 · **Пріоритет:** S\n\nДжерело: BUD-90@PoC v2.\n`,
  'docs/requirements/bud/BUD-90.mvp.md': `# BUD-90 · Синтетична вимога\n${GEN}\n\n**Реліз:** MVP · **Пріоритет:** S\n`,
  'docs/requirements/bud/BUD-90.fingerprints.json': [
    '{',
    '  "PoC/FR 1": "0123456789abcdef",',
    '  "PoC/AC 1": "1111111111111111",',
    '  "PoC v2/FR 1": "0123456789abcdef",',
    '  "PoC v2/AC 2": "2222222222222222",',
    '  "MVP/EC 1": "3333333333333333"',
    '}',
    '',
  ].join('\n'),
  'docs/requirements/bud/BUD-91.md': [
    '# BUD-91 · Друга синтетична вимога',
    '',
    '**Реліз:** PoC (основа); v1 (решта) · **Пріоритет:** M',
    '',
    '## Джерело зрізів',
    '',
    '[лише PoC] **Реліз:** PoC · **Пріоритет:** M',
    '[v1] **Реліз:** v1 · **Пріоритет:** M',
    '',
  ].join('\n'),
  'docs/requirements/bud/BUD-91.poc.md': '# BUD-91\n\n**Реліз:** PoC · **Пріоритет:** M\n',
  'docs/requirements/bud/BUD-91.v1.md': '# BUD-91\n\n**Реліз:** v1 · **Пріоритет:** M\n',
  'apps/web/src/budget.test.ts': [
    'describe("BUD-90@PoC FR 1: limits", () => {',
    '  it("BUD-90@PoC v2 AC 2: flex", () => {});',
    '  it("BUD-90@MVP EC1 and BUD-90 AC1 (plain)", () => {});',
    '  it("BUD-91@v1 AC1: not in the map", () => {});',
    '});',
    '',
  ].join('\n'),
  'apps/web/src/budget.ts': '// BUD-90@PoC v2 in code that is not a test stays.\n',
  'tools/req-check/test/fixture.test.mjs': "// models the old format: BUD-90@PoC v2 stays\n",
};

const MAP = {
  slices: { 'BUD-90@PoC v2': 'accounts', 'BUD-90@MVP': 'family', 'BUD-91@PoC': 'poc' },
  rules: { 'П-16': 'budget', 'П-25': { MVP: 'cloud', 'PoC v2': 'accounts' } },
};

function makeTree(files = TREE) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'relmig-'));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
}

function snapshot(root) {
  const out = {};
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(root, p).split(path.sep).join('/')] = fs.readFileSync(p, 'utf8');
    }
  };
  walk(root);
  return out;
}

function run(root, map, ...flags) {
  const mapFile = path.join(root, '..', `${path.basename(root)}.map.json`);
  fs.writeFileSync(mapFile, JSON.stringify(map));
  const out = [];
  const err = [];
  const code = main(['--root', root, '--map', mapFile, ...flags], { log: (s) => out.push(s), err: (s) => err.push(s) });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

const read = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('migrate-releases: a dry run is the default and changes nothing; it lists the planned renames and edits', () => {
  const root = makeTree();
  const before = snapshot(root);
  const r = run(root, MAP);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(snapshot(root), before);
  assert.match(r.out, /dry run; --write applies it/);
  assert.match(r.out, /rename docs\/requirements\/bud\/BUD-90\.poc-v2\.md → BUD-90\.accounts\.md/);
  assert.match(r.out, /rename docs\/requirements\/bud\/BUD-90\.mvp\.md → BUD-90\.family\.md/);
  assert.match(r.out, /edit apps\/web\/src\/budget\.test\.ts/);
});

test('migrate-releases: --write rewrites marks, tags, references, slice files, test tags and 00-general.md', () => {
  const root = makeTree();
  const r = run(root, MAP, '--write');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /\(applied\)/);
  const files = snapshot(root);
  assert.ok(!('docs/requirements/bud/BUD-90.poc-v2.md' in files) && !('docs/requirements/bud/BUD-90.mvp.md' in files), 'old slice files renamed');
  assert.ok('docs/requirements/bud/BUD-90.poc.md' in files, 'the PoC slice keeps its name (key poc)');
  assert.match(files['docs/requirements/bud/BUD-90.accounts.md'], /^\*\*Реліз:\*\* accounts · \*\*Пріоритет:\*\* S$/m);
  assert.match(files['docs/requirements/bud/BUD-90.accounts.md'], /Джерело: BUD-90@accounts\./);
  assert.match(files['docs/requirements/bud/BUD-90.family.md'], /^\*\*Реліз:\*\* family · /m);
  assert.match(files['docs/requirements/bud/BUD-90.poc.md'], /^\*\*Реліз:\*\* poc · /m);

  const src = files['docs/requirements/bud/BUD-90.md'].split('\n');
  assert.equal(src[2], '**Реліз:** poc (лише ліміти); accounts (метод Flex; див. (v1-mobile)); family (ролі) · **Пріоритет:** S', 'the card mark; text in brackets stays');
  assert.ok(src.includes('- Зрізи: BUD-90@poc, BUD-90@accounts, BUD-90@family'));
  assert.ok(src.includes('| poc | [BUD-90.poc.md](BUD-90.poc.md) | Ліміти |'));
  assert.ok(src.includes('| accounts | [BUD-90.accounts.md](BUD-90.accounts.md) | Flex |'));
  assert.ok(src.includes('| family | [BUD-90.family.md](BUD-90.family.md) | Ролі |'));
  assert.ok(src.includes('[лише poc] **Реліз:** poc · **Пріоритет:** S'));
  assert.ok(src.includes('[лише accounts] **Реліз:** accounts · **Пріоритет:** S'));
  assert.ok(src.includes('[family] **Реліз:** family · **Пріоритет:** S'), 'the last slice stays open-ended');
  assert.ok(src.includes('- [poc] Залежить від: BUD-91@poc'));
  assert.ok(src.includes('#. [poc…accounts] Без перенесення залишку.'), 'a range is written with «…»');
  assert.ok(src.includes('#. [accounts] Метод Flex.'));
  assert.ok(src.includes('#. [MVP–PoC] Зламаний тег.'), 'an unparsable tag stays and is listed');
  assert.ok(src.includes('- [ ] Не тег, а прапорець.'));

  assert.equal(
    files['apps/web/src/budget.test.ts'],
    TREE['apps/web/src/budget.test.ts'].replace('BUD-90@PoC FR', 'BUD-90@poc FR').replace('BUD-90@PoC v2', 'BUD-90@accounts').replace('BUD-90@MVP', 'BUD-90@family'),
  );
  assert.equal(files['apps/web/src/budget.ts'], TREE['apps/web/src/budget.ts'], 'only test files');
  assert.equal(files['tools/req-check/test/fixture.test.mjs'], TREE['tools/req-check/test/fixture.test.mjs'], 'req-check fixtures model the old format');

  const gen = files['docs/requirements/00-general.md'];
  assert.match(gen, /- \*\*П-16\.\*\* Ширини від 360 px — з budget; у budget також застосунки\./, 'a rule mapped to one key');
  assert.match(gen, /- \*\*П-25\.\*\* У PoC лише світла тема; темна — з cloud, підключення банків — з accounts\.\n {2}Друга мова — з cloud\./, 'a rule mapped per old value, continuation line included');
  assert.match(gen, /- \*\*П-7\.\*\* Щось діє з MVP\./, 'a rule without a map entry stays');
  assert.match(
    gen,
    /### Релізи\n\n<!-- release-table:begin -->\n.*\n\n\| № \| Ключ \| Реліз \| Зрізів \|\n\| --- \| --- \| --- \| --- \|\n\| 1 \| poc \| PoC \| 2 \|\n\| 2 \| accounts \| Рахунки \| 1 \|\n\| 3 \| budget \| Бюджет \| 0 \|\n\| 4 \| family \| Родина \| 1 \|\n\| 5 \| cloud \| Хмара \| 0 \|\n<!-- release-table:end -->\n/,
  );
});

test('migrate-releases: fingerprint keys are renamed and every hash is unchanged', () => {
  const root = makeTree();
  const before = JSON.parse(read(root, 'docs/requirements/bud/BUD-90.fingerprints.json'));
  assert.equal(run(root, MAP, '--write').code, 0);
  const after = JSON.parse(read(root, 'docs/requirements/bud/BUD-90.fingerprints.json'));
  const rename = { PoC: 'poc', 'PoC v2': 'accounts', MVP: 'family' };
  const expected = Object.fromEntries(Object.entries(before).map(([k, v]) => [k.replace(/^[^/]+/, (r) => rename[r]), v]));
  assert.deepEqual(after, expected);
  assert.deepEqual(Object.values(after).sort(), Object.values(before).sort());
  assert.deepEqual(Object.keys(after), ['poc/FR 1', 'poc/AC 1', 'accounts/FR 1', 'accounts/AC 2', 'family/EC 1'], 'plan order, then FR, AC, EC');
});

test('migrate-releases: prints what it did not recognise', () => {
  const root = makeTree();
  const { unrecognised } = planMigration(root, MAP);
  const has = (re) => assert.ok(unrecognised.some((u) => re.test(u)), `expected ${re} in:\n${unrecognised.join('\n')}`);
  has(/^docs\/requirements\/bud\/BUD-91\.v1\.md: slice BUD-91@v1 has no map entry$/);
  has(/^docs\/requirements\/bud\/BUD-90\.md:23: BUD-91@v1 has no map entry$/);
  has(/^apps\/web\/src\/budget\.test\.ts:4: BUD-91@v1 has no map entry$/);
  has(/^docs\/requirements\/bud\/BUD-90\.md:29: tag \[MVP–PoC\] is not recognised$/);
  has(/^docs\/requirements\/bud\/BUD-91\.md:3: «Реліз:» value v1 of BUD-91 has no map entry$/);
  has(/^docs\/requirements\/00-general\.md:12: П-7 names MVP, which has no map entry for the rule$/);
  has(/^docs\/requirements\/00-general\.md:7: a table row names the old release «PoC \(веб\)»; edit it by hand$/);
  has(/^docs\/requirements\/bud\/BUD-90\.md:3: «Реліз:» of BUD-90 names an old release value inside \(v1-mobile\); edit it by hand$/);
  assert.ok(!unrecognised.some((u) => /прапорець|\[ \]/.test(u)), 'a checkbox is not a tag');
  const r = run(root, MAP);
  assert.match(r.out, new RegExp(`Not recognised: ${unrecognised.length}\\n`));
  assert.match(r.out, /- apps\/web\/src\/budget\.test\.ts:4: BUD-91@v1 has no map entry/);
});

test('migrate-releases: a map entry for a slice that does not exist is listed', () => {
  const root = makeTree();
  const { unrecognised } = planMigration(root, { ...MAP, slices: { ...MAP.slices, 'BUD-90@v2': 'cloud' } });
  assert.ok(unrecognised.includes('map: «BUD-90@v2 → cloud» names no slice file'));
});

test('migrate-releases: idempotent — a second run with the same map changes nothing', () => {
  const root = makeTree();
  assert.equal(run(root, MAP, '--write').code, 0);
  const once = snapshot(root);
  const first = planMigration(root, MAP);
  assert.deepEqual(first.changes, [], first.changes.map((c) => c.from).join(', '));
  const r = run(root, MAP, '--write');
  assert.equal(r.code, 0);
  assert.match(r.out, /0 files: nothing to change\./);
  assert.deepEqual(snapshot(root), once);
});

test('migrate-releases: refuses, writing nothing, when the map names a key absent from releases.md', () => {
  const root = makeTree();
  const before = snapshot(root);
  for (const map of [
    { slices: { ...MAP.slices, 'BUD-90@MVP': 'mvp' } },
    { slices: MAP.slices, rules: { 'П-16': 'web-mobile' } },
    { slices: MAP.slices, rules: { 'П-25': { MVP: 'MVP' } } },
  ]) {
    for (const flags of [[], ['--write']]) {
      const r = run(root, map, ...flags);
      assert.equal(r.code, 2, JSON.stringify(map));
      assert.match(r.err, /refused, nothing written: .*key «(mvp|web-mobile|MVP)» is not in docs\/plans\/releases\.md/);
      assert.deepEqual(snapshot(root), before);
    }
  }
});

test('migrate-releases: refuses a PoC slice mapped elsewhere, keys out of plan order, and a malformed map', () => {
  const root = makeTree();
  const before = snapshot(root);
  const cases = [
    [{ slices: { 'BUD-90@PoC': 'accounts' } }, /a PoC slice keeps the key poc/],
    [{ slices: { 'BUD-90@PoC v2': 'family', 'BUD-90@MVP': 'accounts' } }, /BUD-90: slice PoC v2 → family and slice MVP → accounts/],
    [{ slices: { 'BUD-90@PoC v2': 'family', 'BUD-90@MVP': 'family' } }, /must be distinct and in the order/],
    [{ slices: { 'MVP': 'family' } }, /is not «<ID>@/],
    [{ default: 'family' }, /unknown field «default»/],
    [{ slices: { 'BUD-90@MVP': 'family' }, items: { 'BUD-90@MVP FR 1': 'cloud' } }, /BUD-90@MVP is in «slices», but it has an item that goes to another key; run --move for the item first/], // req-check-ignore-mention
  ];
  for (const [map, re] of cases) {
    const r = run(root, map, '--write');
    assert.equal(r.code, 2, JSON.stringify(map));
    assert.match(r.err, re);
  }
  assert.deepEqual(snapshot(root), before);
});

test('migrate-releases: the release keys, names and order come only from docs/plans/releases.md', () => {
  const files = { ...TREE, 'docs/plans/releases.md': TREE['docs/plans/releases.md'].replace('| 2 | accounts | Рахунки |', '| 2 | accounts | Рахунки й графіки |') };
  const root = makeTree(files);
  assert.equal(run(root, MAP, '--write').code, 0);
  assert.match(read(root, 'docs/requirements/00-general.md'), /\| 2 \| accounts \| Рахунки й графіки \| 1 \|/);
  const noPlan = makeTree(Object.fromEntries(Object.entries(TREE).filter(([k]) => k !== 'docs/plans/releases.md')));
  const r = run(noPlan, MAP);
  assert.equal(r.code, 2);
  assert.match(r.err, /docs\/plans\/releases\.md: not found/);
});

test('migrate-releases: current documents outside the requirement files follow the renamed slices or are listed', () => {
  const files = {
    ...TREE,
    'docs/ux/use-cases/UC-BUD.md': 'Вимоги: BUD-90@PoC v2, BUD-91@v1; [зріз](../../requirements/bud/BUD-90.mvp.md), [PoC](../../requirements/bud/BUD-90.poc.md).\n',
    'docs/ux/journeys/UJ-90.md': '## Етап 1\n\n*Реліз етапу:* MVP.\n',
    'apps/api/src/modules/budget/README.md': '# budget\n\nСлайс: BUD-90@MVP.\n',
    'docs/requirements/00-general.md': `${TREE['docs/requirements/00-general.md']}\n| Платформи | MVP — лише веб |\n`,
  };
  const root = makeTree(files);
  const { unrecognised } = planMigration(root, MAP);
  const has = (re) => assert.ok(unrecognised.some((u) => re.test(u)), `expected ${re} in:\n${unrecognised.join('\n')}`);
  has(/^docs\/ux\/use-cases\/UC-BUD\.md:1: BUD-91@v1 has no map entry$/);
  has(/^docs\/ux\/journeys\/UJ-90\.md:3: «Реліз етапу:» «MVP» has no scenario of that release with a map entry in this stage; give it a key by hand$/);
  has(/^docs\/requirements\/00-general\.md:\d+: names the old release value «MVP» outside the П-rules; edit it by hand$/);
  assert.equal(run(root, MAP, '--write').code, 0);
  assert.equal(
    read(root, 'docs/ux/use-cases/UC-BUD.md'),
    'Вимоги: BUD-90@accounts, BUD-91@v1; [зріз](../../requirements/bud/BUD-90.family.md), [PoC](../../requirements/bud/BUD-90.poc.md).\n',
  );
  assert.equal(read(root, 'apps/api/src/modules/budget/README.md'), '# budget\n\nСлайс: BUD-90@family.\n');
  assert.equal(read(root, 'docs/ux/journeys/UJ-90.md'), files['docs/ux/journeys/UJ-90.md'], 'listed, not rewritten');
  assert.deepEqual(planMigration(root, MAP).changes, [], 'still idempotent');
});

test('migrate-releases: --root without a value exits with code 2 and a usage message, like --map', () => {
  const err = [];
  const code = main(['--map', 'map.json', '--root'], { log() {}, err: (s) => err.push(s) });
  assert.equal(code, 2);
  assert.match(err.join('\n'), /--root needs a directory \(usage: /);
  const err2 = [];
  assert.equal(main(['--root', '/nonexistent', '--map'], { log() {}, err: (s) => err2.push(s) }), 2);
  assert.match(err2.join('\n'), /--map <map\.json> is required/);
});

test('migrate-releases: an item entry of a slice that is not in «slices» is accepted (the item is moved by --move)', () => {
  const root = makeTree();
  const r = run(root, { ...MAP, items: { 'BUD-91@v1 FR 1': 'cloud', 'BUD-91@v1 AC 2': 'family' } }); // req-check-ignore-mention
  assert.equal(r.code, 0, r.err);
});

const ACC_FILES = {
  'docs/requirements/acc/ACC-90.md': [
    '# ACC-90 · Друга синтетична вимога',
    '',
    '**Реліз:** PoC (основа); MVP (решта) · **Пріоритет:** M',
    '',
    '## Джерело зрізів',
    '',
    '[лише PoC] **Реліз:** PoC · **Пріоритет:** M',
    '[MVP] **Реліз:** MVP · **Пріоритет:** M',
    '',
    '- [MVP] Залежить від: BUD-90@MVP',
    '',
  ].join('\n'),
  'docs/requirements/acc/ACC-90.poc.md': '# ACC-90\n\n**Реліз:** PoC · **Пріоритет:** M\n',
  'docs/requirements/acc/ACC-90.mvp.md': '# ACC-90\n\n**Реліз:** MVP · **Пріоритет:** M\n',
  'apps/web/src/acc.test.ts': 'it("ACC-90@MVP AC1: x and BUD-90@MVP EC1", () => {});\n',
};
const ACC_MAP = { slices: { ...MAP.slices, 'ACC-90@MVP': 'family' }, rules: MAP.rules };

test('migrate-releases: --modules migrates only the listed modules; every other file stays byte-identical', () => {
  const root = makeTree({ ...TREE, ...ACC_FILES });
  const before = snapshot(root);
  const r = run(root, ACC_MAP, '--modules', 'ACC', '--write');
  assert.equal(r.code, 0, r.err);
  const after = snapshot(root);
  assert.ok('docs/requirements/acc/ACC-90.family.md' in after && !('docs/requirements/acc/ACC-90.mvp.md' in after), 'the ACC slice is renamed');
  assert.ok('docs/requirements/acc/ACC-90.poc.md' in after, 'the ACC PoC slice keeps its key');
  assert.match(after['docs/requirements/acc/ACC-90.md'], /^\*\*Реліз:\*\* poc \(основа\); family \(решта\)/m);
  assert.match(after['docs/requirements/acc/ACC-90.md'], /- \[family\] Залежить від: BUD-90@MVP/, 'a reference to another module is not rewritten');
  assert.equal(after['apps/web/src/acc.test.ts'], 'it("ACC-90@family AC1: x and BUD-90@MVP EC1", () => {});\n');
  for (const f of Object.keys(before)) {
    if (f.startsWith('docs/requirements/acc/') || f === 'apps/web/src/acc.test.ts') continue;
    assert.equal(after[f], before[f], `${f} unchanged`);
  }
  for (const f of Object.keys(after)) if (!(f in before)) assert.ok(f.startsWith('docs/requirements/acc/'), `${f} is a new file of the module`);
});

test('migrate-releases: a reference to a migrated module slice is rewritten in other modules; without --modules both modules migrate', () => {
  const files = { ...TREE, ...ACC_FILES, 'docs/requirements/bud/BUD-91.md': `${TREE['docs/requirements/bud/BUD-91.md']}- Залежить від: ACC-90@MVP\n` };
  const scopedRoot = makeTree(files);
  assert.equal(run(scopedRoot, ACC_MAP, '--modules', 'acc', '--write').code, 0);
  assert.match(read(scopedRoot, 'docs/requirements/bud/BUD-91.md'), /ACC-90@family/);
  assert.match(read(scopedRoot, 'docs/requirements/bud/BUD-91.md'), /\[лише PoC\]/, 'BUD-91 tags stay old');

  const fullRoot = makeTree(files);
  assert.equal(run(fullRoot, ACC_MAP, '--write').code, 0);
  const full = snapshot(fullRoot);
  assert.ok('docs/requirements/bud/BUD-90.family.md' in full && 'docs/requirements/acc/ACC-90.family.md' in full);
  assert.match(full['docs/requirements/00-general.md'], /release-table:begin/);
});

test('migrate-releases: --modules without a value exits with code 2', () => {
  const root = makeTree();
  const r = run(root, MAP, '--modules');
  assert.equal(r.code, 2);
  assert.match(r.err, /--modules needs module prefixes/);
});
