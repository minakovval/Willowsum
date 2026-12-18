// Owner decision 2026-12-18 (docs/decisions/log/2026-12-18-fr-coverage-from-ac.md), option «а»: an FR item counts as
// covered when every AC and EC that names it in the trailing «(FR n)» is covered. Tests are named by the behaviours of
// the PRC-02 brief: (1) a test that names the FR still covers it; (2) all linked AC/EC covered → FR covered;
// (3) one linked AC/EC not covered → FR not covered; (4) a linked AC/EC marked «не тестується» is ignored;
// (5) an FR with no linked AC/EC is unchanged; (6) «(FR 9)» naming no FR is reported; (7) no fingerprint is needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../index.mjs';
import { frLinksOf } from '../lib/items.mjs';
import { card, readme } from './helpers.mjs';

const DECISION = 'Рішення власника (2026-12-18): схвалено варіант «а».';
const gwt = (t, links) => `**Given** умова ${t} **When** дія **Then** результат.${links ? ` (${links})` : ''}`;

const source = ({ ac = [gwt('1', 'FR 1'), gwt('2', 'FR 1, FR 2')], ec = '- [PoC] Випадок. (FR 2)' } = {}) => `${card('TST-17', ['PoC'])}
## Джерело зрізів

**Реліз:** PoC · **Пріоритет:** S

**Зв'язки**
- Розширює: —
- Залежить від: —
- Дизайн: —
- Спільні правила: —
- Сценарії: —
- Модуль: budget
- Перевіряється: apps/web/budget.test.ts

**Мета.** Як користувач, я хочу щось.

**Функціональні вимоги**
#. [PoC] Перша вимога.
#. [PoC] Друга вимога.
#. [PoC] Третя вимога, без AC.

**Критерії приймання**
${ac.map((a) => `#. [PoC] ${a}`).join('\n')}

**Граничні випадки**
${ec}
`;

function fixture(opts, tests) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'req-check-frcov-'));
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  put('docs/requirements/tst/TST-17.md', source(opts));
  put('docs/requirements/tst/README.md', readme('TST', [['TST-17', 'Назва', 'PoC', 'S']]));
  put('apps/web/budget.test.ts', tests);
  main(['--root', root, '--no-baseline', '--quiet', '--views'], () => {});
  return { root, put, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}
const run = (root, args = []) => {
  const logs = [];
  const code = main(['--root', root, '--no-baseline', '--quiet', ...args], (l) => logs.push(l));
  return { code, out: logs.join('\n') };
};
const row = (out) => /^\| TST-17@PoC \| (\S+) \| (\S+) \| (\S+) \| (.*) \|$/m.exec(out)?.slice(1);
const t = (...names) => names.map((n) => `it("TST-17@PoC ${n}", () => {});`).join('\n');

test('FR cov item 1: a test that names the FR still covers it, with no AC or EC linked', () => {
  const f = fixture({}, t('FR 3'));
  assert.deepEqual(row(run(f.root, ['--coverage']).out), ['1/3', '0/2', '0/1', 'FR1, FR2, AC1, AC2, EC1']);
  f.done();
});

test('FR cov item 2: every AC and EC that names an FR covered → the FR is covered, and counted as derived', () => {
  const f = fixture({}, t('AC 1', 'AC 2', 'EC 1'));
  const r = run(f.root, ['--coverage']);
  assert.deepEqual(row(r.out), ['2/3', '2/2', '1/1', 'FR3']);
  assert.match(r.out, /^PoC — FR покрито через AC\/EC: 2$/m);
  f.done();
});

test('FR cov item 2b: an FR named by a test and also fully linked is not counted as derived (only purely derived FR count)', () => {
  // FR 1 is named by a test and its AC 1 and AC 2 are covered; FR 2 stays uncovered (EC 1 has no test), FR 3 has no link.
  const f = fixture({}, t('FR 1', 'AC 1', 'AC 2'));
  const r = run(f.root, ['--coverage']);
  assert.deepEqual(row(r.out), ['1/3', '2/2', '0/1', 'FR2, FR3, EC1']);
  assert.doesNotMatch(r.out, /FR покрито через AC\/EC/);
  f.done();
});

test('FR cov item 3: one linked AC or EC not covered → the FR is not covered', () => {
  // FR 1 is linked by AC 1 and AC 2; AC 2 has no test. FR 2 is linked by AC 2 and EC 1.
  const f = fixture({}, t('AC 1', 'EC 1'));
  assert.deepEqual(row(run(f.root, ['--coverage']).out), ['0/3', '1/2', '1/1', 'FR1, FR2, FR3, AC2']);
  f.done();
});

test('FR cov item 4: a linked AC marked «не тестується» is ignored; all its links untestable → the FR is unchanged', () => {
  const note = '*Не тестується (D2): функції немає.*';
  const f = fixture({ ac: [gwt('1', 'FR 1'), `${gwt('2', 'FR 1, FR 2')} ${note}`], ec: `- [PoC] Випадок. (FR 2) ${note}` }, t('AC 1'));
  // FR 1: AC 1 covered, AC 2 ignored → covered. FR 2: both links untestable → no derived coverage.
  assert.deepEqual(row(run(f.root, ['--coverage']).out), ['1/3', '1/1', '0/0', 'FR2, FR3']);
  f.done();
});

test('FR cov item 5: an FR with no linked AC or EC is unchanged (not covered without a test naming it)', () => {
  const f = fixture({ ac: [gwt('1', ''), gwt('2', '')], ec: '- [PoC] Випадок.' }, t('AC 1', 'AC 2', 'EC 1'));
  assert.deepEqual(row(run(f.root, ['--coverage']).out), ['0/3', '2/2', '1/1', 'FR1, FR2, FR3']);
  f.done();
});

test('FR cov item 6: a «(FR 9)» that names no FR of the slice is a criteria error at its source line', () => {
  const f = fixture({ ac: [gwt('1', 'FR 1'), gwt('2', 'FR 9')] }, t('AC 1'));
  const r = run(f.root);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /docs\/requirements\/tst\/TST-17\.md:\d+.*AC 2: «\(FR 9\)» names an item the requirement does not have/);
  f.done();
  const ok = fixture({}, t('AC 1'));
  assert.equal(run(ok.root).code, 0);
  ok.done();
});

test('FR cov item 7: a derived-only FR needs no fingerprint (the AC and EC fingerprints guard the text)', () => {
  const f = fixture({}, t('AC 1', 'AC 2', 'EC 1'));
  run(f.root, ['--update-fingerprints', 'TST-17']);
  const fp = fs.readFileSync(path.join(f.root, 'docs/requirements/tst/TST-17.fingerprints.json'), 'utf8');
  assert.match(fp, /AC 1/);
  assert.doesNotMatch(fp, /FR 1/);
  f.done();
});

test('FR cov: the trailing link forms are read, a link in the middle of the text is not', () => {
  assert.deepEqual(frLinksOf(['1. Текст. (FR 1)']), [1]);
  assert.deepEqual(frLinksOf(['1. Текст. (FR 1, 3)']), [1, 3]);
  assert.deepEqual(frLinksOf(['1. Текст. (FR 1, FR 4)']), [1, 4]);
  assert.deepEqual(frLinksOf(['1. Текст. (FR 2–4)']), [2, 3, 4]);
  assert.deepEqual(frLinksOf(['1. Початок', '   продовження. (FR 2)']), [2]);
  assert.deepEqual(frLinksOf(['1. Текст. (FR 2) *Не тестується (D1): причина.*']), [2]);
  assert.deepEqual(frLinksOf(['1. Див. (FR 2) далі.']), []);
});
