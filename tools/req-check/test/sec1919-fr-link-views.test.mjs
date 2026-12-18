// Security review of PR #1919: a «(FR n)» is a number, and the release views of one source number FR differently.
// A link written for one view must not credit a different FR in another view.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../index.mjs';
import { card, readme } from './helpers.mjs';

const source = `${card('TST-18', ['PoC', 'MVP'])}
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
#. [MVP] Нова вимога MVP, без тесту.
#. [PoC] Третя вимога.

**Критерії приймання**
#. [PoC] **Given** умова **When** дія **Then** результат. (FR 2)

**Граничні випадки**
- [PoC] Випадок. (FR 1)
`;

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'req-check-sec1919-'));
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  put('docs/requirements/tst/TST-18.md', source);
  put('docs/requirements/tst/README.md', readme('TST', [['TST-18', 'Назва', 'PoC', 'S']]));
  put('apps/web/budget.test.ts', 'it("TST-18@PoC AC 1", () => {});\nit("TST-18@PoC EC 1", () => {});\n');
  main(['--root', root, '--no-baseline', '--quiet', '--views'], () => {});
  return { root, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}
const run = (root, args = []) => {
  const logs = [];
  const code = main(['--root', root, '--no-baseline', '--quiet', ...args], (l) => logs.push(l));
  return { code, out: logs.join('\n') };
};

test('sec1919: a «(FR 2)» written for the PoC view does not cover the MVP FR 2 that no test checks', () => {
  const f = fixture();
  const out = run(f.root, ['--coverage']).out;
  // MVP view: FR 1 Перша, FR 2 Нова (no test), FR 3 Третя. AC 1 «(FR 2)» meant «Третя вимога» (PoC FR 2).
  const mvp = /^\| TST-18@MVP \| (\S+) \|.*\| (.*) \|$/m.exec(out);
  assert.ok(mvp, out);
  assert.ok(mvp[2].split(', ').includes('FR2'), `MVP FR 2 «Нова вимога MVP» must stay uncovered: ${mvp[0]}`);
  f.done();
});

test('sec1919: a «(FR n)» that names different FR in different views is a criteria error', () => {
  const f = fixture();
  const r = run(f.root);
  assert.match(r.out, /fr-link-ambiguous/);
  assert.match(r.out, /AC 1: «\(FR …\)» names different FR in TST-18@PoC and TST-18@MVP/);
  f.done();
});

test('sec1919: the trailing-link pattern stays linear on a long run of spaces after «(FR n)»', async () => {
  const { frLinksOf } = await import('../lib/items.mjs');
  const t0 = performance.now();
  assert.deepEqual(frLinksOf([`1. Текст. (FR 1)${' '.repeat(200000)}x`]), []);
  assert.ok(performance.now() - t0 < 500, `took ${Math.round(performance.now() - t0)} ms`);
  assert.deepEqual(frLinksOf(['1. Текст. (FR 1) .']), [1]);
});

// CI on 612f965f (CMP-33, DS-06): an FR replaced by its own variant at the same number keeps the link valid.
function variantFixture(frs) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'req-check-sec1919v-'));
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  put('docs/requirements/tst/TST-18.md', source.replace(/(\*\*Функціональні вимоги\*\*\n)[\s\S]*?\n\n/, `$1${frs}\n\n`));
  put('docs/requirements/tst/README.md', readme('TST', [['TST-18', 'Назва', 'PoC', 'S']]));
  put('apps/web/budget.test.ts', 'it("TST-18@PoC AC 1", () => {});\nit("TST-18@PoC EC 1", () => {});\n');
  main(['--root', root, '--no-baseline', '--quiet', '--views'], () => {});
  return { root, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('sec1919: an FR replaced by its MVP variant at the same number is not an ambiguous link', () => {
  const f = variantFixture('#. [PoC] Перша вимога.\n#. [лише PoC] Друга вимога.\n#. [MVP] Друга вимога, варіант MVP.\n#. [PoC] Третя вимога.');
  const r = run(f.root);
  assert.doesNotMatch(r.out, /fr-link-ambiguous/, r.out);
  f.done();
});

test('sec1919: an FR removed in MVP shifts the later numbers, and the link is ambiguous', () => {
  const f = variantFixture('#. [лише PoC] Перша вимога.\n#. [PoC] Друга вимога.\n#. [PoC] Третя вимога.');
  const r = run(f.root);
  assert.match(r.out, /AC 1: «\(FR …\)» names different FR in TST-18@PoC and TST-18@MVP/, r.out);
  f.done();
});
