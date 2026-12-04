// Створено: 2026-12-04
// The pieces of «req-check reads the tree after the release migration» (relkeys-2), one behaviour per test, on
// synthetic inputs: the checker side (links, fingerprints, mentions, show, impact, traceability) and the migration
// side (the «— MVP» tail, module README cells, the index release mix). The end-to-end run on a copy of the real tree is
// relkeys-after.test.mjs. Never writes under docs/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { releasesOf, parseLinkBlock, field } from '../lib/links.mjs';
import { currentItems } from '../lib/fingerprints.mjs';
import { findMentions } from '../lib/coverage.mjs';
import { resolveSlice } from '../lib/show.mjs';
import { computeImpact } from '../lib/impact.mjs';
import { buildModel } from '../lib/model.mjs';
import { renderTraceability } from '../lib/traceability.mjs';
import { makeRegistries } from '../lib/registries.mjs';
import { runChecks } from '../lib/run.mjs';
import { main as migrate, planMigration } from '../migrate-releases.mjs';
import { corpus, req, card, slice, generalAndArc } from './helpers.mjs';

const facts = () => JSON.parse(fs.readFileSync(new URL('../facts.json', import.meta.url), 'utf8'));

/** A card with two slices in key form: BUD-16@poc and BUD-16@accounts. */
const keyed = (extendsOf = 'BUD-16@poc') => ({
  ...generalAndArc(),
  'bud/BUD-16.md': card('BUD-16', ['poc', 'accounts']),
  'bud/BUD-16.poc.md': slice('BUD-16', 'poc'),
  'bud/BUD-16.accounts.md': slice('BUD-16', 'accounts', { Розширює: [extendsOf] }),
});

test('releasesOf: keys and «— key» tails are releases; poc is PoC; «основа … — poc» is the foundation', () => {
  assert.deepEqual(releasesOf('poc (ліміти); accounts (Flex); решта — budget'), { releases: ['PoC', 'accounts', 'budget'], foundation: null });
  assert.deepEqual(releasesOf('основа в архітектурі й моделі даних — poc (П-24); beta'), { releases: ['beta'], foundation: 'PoC' });
});

test('parseLinkBlock: a reference @poc reads as @PoC, a reference @accounts stays as written', () => {
  const block = parseLinkBlock(["**Зв'язки**", '- Розширює: BUD-16@poc', '- Залежить від: BUD-01@poc, BUD-02@accounts']);
  assert.deepEqual(field(block, 'Розширює').values, ['BUD-16@PoC']);
  assert.deepEqual(field(block, 'Залежить від').values, ['BUD-01@PoC', 'BUD-02@accounts']);
});

test('model: a card in key form has slices BUD-16@PoC and BUD-16@accounts and passes the checks', () => {
  const c = corpus(keyed());
  const m = buildModel(c);
  const f = m.features.get('BUD-16');
  assert.equal(f.keyed, true);
  assert.deepEqual(f.slices.map((s) => s.sid), ['BUD-16@PoC', 'BUD-16@accounts']);
  const own = runChecks(c, facts()).findings.filter((x) => x.file?.includes('BUD-16') && x.severity === 'error');
  assert.deepEqual(own, []);
});

test('checks: a wrong «Розширює» in key form names the expected slice in key form (BUD-16@poc)', () => {
  const findings = runChecks(corpus(keyed('BUD-16@budget')), facts()).findings.filter((x) => x.rule === 'extends-invalid');
  assert.equal(findings.length, 1);
  assert.match(findings[0].message, /must be exactly BUD-16@poc, the previous slice of BUD-16/);
});

test('fingerprints: the item keys of a card in key form are written as poc/… and accounts/…', () => {
  const keys = [...currentItems(buildModel(corpus(keyed())).features.get('BUD-16')).keys()];
  assert.ok(keys.includes('poc/FR 1') && keys.includes('accounts/AC 1'), keys.join(', '));
  assert.ok(!keys.some((k) => k.startsWith('PoC/')), keys.join(', '));
});

test('findMentions: a mention with @accounts is of release accounts, a mention with @poc is of release PoC', () => {
  // The fixture names real items; the marker keeps it out of the repository's own coverage.
  const ms = findMentions([{ rel: 'a.test.ts', text: 'it("BUD-16@accounts AC1", () => {});\nit("BUD-16@poc FR 1", () => {});\n' }]); // req-check-ignore-mention
  assert.deepEqual(ms.map((x) => [x.id, x.release, x.kind, x.n]), [['BUD-16', 'accounts', 'AC', 1], ['BUD-16', 'PoC', 'FR', 1]]);
});

test('show: --show BUD-16@poc resolves to the PoC slice', () => {
  const m = buildModel(corpus(keyed()));
  assert.equal(resolveSlice(m, 'BUD-16@poc').slice.sid, 'BUD-16@PoC');
});

test('impact: --impact BUD-16@poc starts at the PoC slice and reaches BUD-16@accounts, which extends it', () => {
  const m = buildModel(corpus(keyed()));
  const r = computeImpact(m, makeRegistries({ screens: [] }), 'BUD-16@poc');
  assert.equal(r.kind, 'slice');
  assert.deepEqual(r.slices.map((x) => x.slice.sid), ['BUD-16@PoC', 'BUD-16@accounts']);
});

test('traceability: release files follow the keys, and a screen whose release is not a listed key is listed apart', () => {
  const m = buildModel(corpus({ ...generalAndArc(), 'bud/BUD-01.md': req('BUD-01', { release: '**Реліз:** poc; решта — accounts · **Пріоритет:** M' }) }));
  const reg = makeRegistries({ screens: [{ id: 'S-121', release: 'MVP', title: 'Бюджет', requirements: ['BUD-01'] }, { id: 'S-131', release: 'PoC', title: 'Ціль', requirements: ['BUD-01'] }] });
  const out = renderTraceability(m, reg);
  assert.deepEqual([...out.keys()].filter((k) => k.startsWith('release-')).sort(), ['release-accounts.md', 'release-poc.md']);
  assert.match(out.get('coverage.md'), /## Screens whose release is not listed \(1\)\n[\s\S]*- MVP \(1\): S-121/);
});

test('traceability: an unmigrated tree keeps the six old release files and has no «not listed» section', () => {
  const m = buildModel(corpus({ ...generalAndArc(), 'bud/BUD-01.md': req('BUD-01', { release: '**Реліз:** PoC; решта — MVP · **Пріоритет:** M' }) }));
  const out = renderTraceability(m, makeRegistries({ screens: [{ id: 'S-121', release: 'MVP', title: 'Бюджет', requirements: ['BUD-01'] }] }));
  assert.equal([...out.keys()].filter((k) => k.startsWith('release-')).length, 6);
  assert.doesNotMatch(out.get('coverage.md'), /not listed/);
});

// --- migration side -----------------------------------------------------------------------------------------------

const PLAN = ['# Релізи', '', '| № | Ключ | Реліз | Що входить |', '| --- | --- | --- | --- |', '| 1 | poc | PoC | Перший |', '| 2 | accounts | Рахунки | Другий |', '| 3 | budget | Бюджет | Третій |', ''].join('\n');
const GEN = (id) => `> Згенеровано з [${id}.md](${id}.md) командою \`node tools/req-check/index.mjs --views\`. Не редагувати: змінюйте джерело.`;

function tree({ indexMix = 'PoC 1, MVP 1' } = {}) {
  const files = {
    'docs/plans/releases.md': PLAN,
    'docs/requirements/README.md': ['# Вимоги', '', '| Код | Папка | Зміст | Файлів | Релізи |', '| --- | --- | --- | --- | --- |', `| BUD | [bud/](bud/README.md) | Бюджети | 2 | ${indexMix} |`, ''].join('\n'),
    'docs/requirements/bud/README.md': ['# BUD', '', '| ID | Назва | Реліз | Пріоритет |', '| --- | --- | --- | --- |', '| [BUD-01](BUD-01.md) | Перша | PoC; решта — MVP | M |', '| [BUD-02](BUD-02.md) | Друга | MVP | S |', ''].join('\n'),
    'docs/requirements/bud/BUD-01.md': ['# BUD-01 · Перша', '', '**Реліз:** PoC; решта — MVP · **Пріоритет:** M', '', '## Джерело зрізів', '', '[лише PoC] **Реліз:** PoC · **Пріоритет:** M', '[MVP] **Реліз:** MVP · **Пріоритет:** M', ''].join('\n'),
    'docs/requirements/bud/BUD-01.poc.md': `# BUD-01 · Перша\n${GEN('BUD-01')}\n\n**Реліз:** PoC · **Пріоритет:** M\n`,
    'docs/requirements/bud/BUD-01.mvp.md': `# BUD-01 · Перша\n${GEN('BUD-01')}\n\n**Реліз:** MVP · **Пріоритет:** M\n`,
    'docs/requirements/bud/BUD-02.md': ['# BUD-02 · Друга', '', '**Реліз:** MVP (обсяг); основа в архітектурі й моделі даних — PoC (П-24) · **Пріоритет:** S', ''].join('\n'),
  };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'relkeys2-mig-'));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
}
const MAP = { slices: { 'BUD-01@MVP': 'budget', 'BUD-02@MVP': 'accounts' }, rules: {} };
const read = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8');

function write(root, map = MAP) {
  const mapFile = `${root}.map.json`;
  fs.writeFileSync(mapFile, JSON.stringify(map));
  const out = [];
  const code = migrate(['--root', root, '--map', mapFile, '--write'], { log: (l) => out.push(l), err: (l) => out.push(l) });
  fs.rmSync(mapFile);
  return { code, out: out.join('\n') };
}

test('migrate-releases: a «— MVP» tail and an «основа … — PoC (…)» foundation of «Реліз:» become keys', () => {
  const root = tree();
  assert.equal(write(root).code, 0);
  assert.match(read(root, 'docs/requirements/bud/BUD-01.md'), /^\*\*Реліз:\*\* poc; решта — budget · /mu);
  assert.match(read(root, 'docs/requirements/bud/BUD-02.md'), /^\*\*Реліз:\*\* accounts \(обсяг\); основа в архітектурі й моделі даних — poc \(П-24\) · /mu);
  fs.rmSync(root, { recursive: true, force: true });
});

test('migrate-releases: a tail value without a map entry is listed and left as it is', () => {
  const root = tree();
  const { unrecognised } = planMigration(root, { slices: { 'BUD-02@MVP': 'accounts' }, rules: {} });
  assert.ok(unrecognised.some((u) => /BUD-01\.md:3: «Реліз:» value MVP of BUD-01 has no map entry$/.test(u)), unrecognised.join('\n'));
  fs.rmSync(root, { recursive: true, force: true });
});

test('migrate-releases: the release cell of a module README row is rewritten like the file’s «Реліз:»', () => {
  const root = tree();
  write(root);
  const text = read(root, 'docs/requirements/bud/README.md');
  assert.match(text, /^\| \[BUD-01\]\(BUD-01\.md\) \| Перша \| poc; решта — budget \| M \|$/mu);
  assert.match(text, /^\| \[BUD-02\]\(BUD-02\.md\) \| Друга \| accounts \| S \|$/mu);
  fs.rmSync(root, { recursive: true, force: true });
});

test('migrate-releases: the index release mix is recounted from the migrated main releases in plan order', () => {
  const root = tree();
  write(root);
  assert.match(read(root, 'docs/requirements/README.md'), /^\| BUD \| \[bud\/\]\(bud\/README\.md\) \| Бюджети \| 2 \| poc 1, accounts 1 \|$/mu);
  fs.rmSync(root, { recursive: true, force: true });
});

test('migrate-releases: an index mix that did not match its files is listed for a hand recount and not changed', () => {
  const root = tree({ indexMix: 'PoC 2' });
  const { unrecognised } = planMigration(root, MAP);
  assert.ok(unrecognised.some((u) => /README\.md:5: release mix of bud\/ «PoC 2» does not match its files; recount it by hand$/.test(u)), unrecognised.join('\n'));
  write(root);
  assert.match(read(root, 'docs/requirements/README.md'), /\| 2 \| PoC 2 \|$/mu);
  fs.rmSync(root, { recursive: true, force: true });
});
