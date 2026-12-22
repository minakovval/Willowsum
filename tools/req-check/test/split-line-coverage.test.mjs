// A criterion kept on two source lines only because its trailing «(FR n)» differs between the releases («[лише poc] X»
// and «[accounts] X (FR 1)») is one item: the test of the first covers the second. A reworded line is a new item.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../index.mjs';
import { withoutFrLink } from '../lib/items.mjs';
import { card, readme } from './helpers.mjs';

const AC = '**Given** умова **When** дія **Then** результат.';

function run(id, later, tests, args = ['--coverage']) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'req-check-split-'));
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  put(`docs/requirements/tst/${id}.md`, `${card(id, ['PoC', 'v1'])}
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
#. [PoC, v1] Перша вимога.

**Критерії приймання**
#. [лише PoC] ${AC}
#. [v1] ${later}

**Граничні випадки**
- [PoC, v1] Випадок.
`);
  put('docs/requirements/tst/README.md', readme('TST', [[id, 'Назва', 'PoC, v1', 'S']]));
  put('apps/web/budget.test.ts', tests);
  main(['--root', root, '--no-baseline', '--quiet', '--views'], () => {});
  const logs = [];
  const code = main(['--root', root, '--no-baseline', '--quiet', ...args], (l) => logs.push(l));
  fs.rmSync(root, { recursive: true, force: true });
  return { code, out: logs.join('\n') };
}
const row = (out, sid) => out.split('\n').find((l) => l.startsWith(`| ${sid} |`));

test('split line: the PoC test covers the later line that differs only by «(FR n)», and its FR with it', () => {
  const { out } = run('TST-18', `${AC} (FR 1)`, 'it("TST-18@PoC AC 1", () => {});');
  assert.equal(row(out, 'TST-18@v1'), '| TST-18@v1 | 1/1 | 1/1 | 0/1 | EC1 |');
  // The PoC line has no «(FR n)», so it covers its criterion only.
  assert.equal(row(out, 'TST-18@PoC'), '| TST-18@PoC | 0/1 | 1/1 | 0/1 | FR1, EC1 |');
});

test('split line: a reworded later line is not covered by the PoC test', () => {
  const { out } = run('TST-18', `${AC.replace('результат', 'інший результат')} (FR 1)`, 'it("TST-18@PoC AC 1", () => {});');
  assert.equal(row(out, 'TST-18@v1'), '| TST-18@v1 | 0/1 | 0/1 | 0/1 |');
});

test('split line: a later line marked «не тестується» stays out of the count', () => {
  const { out } = run('TST-18', `${AC} (FR 1) *Не тестується (D1): причина.*`, 'it("TST-18@PoC AC 1", () => {});');
  assert.equal(row(out, 'TST-18@v1'), '| TST-18@v1 | 0/1 | 0/0 | 0/1 |');
});

test('split line: a twin that no test names asks for no fingerprint', () => {
  const { out } = run('TST-18', `${AC} (FR 1)`, 'it("TST-18@PoC AC 1", () => {});', ['--check-fingerprints', '--require-fingerprints']);
  assert.match(out, /PoC AC 1: named by tests/);
  assert.doesNotMatch(out, /v1 AC 1: named by tests/);
});

test('withoutFrLink: only the trailing link goes, the rest of the text stays', () => {
  assert.deepEqual(withoutFrLink(['1. Текст. (FR 1, 3)']), ['1. Текст.']);
  assert.deepEqual(withoutFrLink(['1. Текст (FR 2).']), ['1. Текст.']);
  assert.deepEqual(withoutFrLink(['1. Початок', '   кінець. (FR 2–4)', '']), ['1. Початок', '   кінець.']);
  assert.deepEqual(withoutFrLink(['1. Див. (FR 2) далі.']), ['1. Див. (FR 2) далі.']);
  assert.deepEqual(withoutFrLink([]), []);
});
