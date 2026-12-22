// The guards of textKey: a criterion covers its twin only inside one requirement and one item kind, and a twin FR is
// counted as named, not as derived through its AC.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../index.mjs';
import { card, readme } from './helpers.mjs';

const AC = '**Given** умова **When** дія **Then** результат.';
const source = (id, frs, acs) => `${card(id, ['PoC', 'v1'])}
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
${frs.join('\n')}

**Критерії приймання**
${acs.join('\n')}

**Граничні випадки**
- [PoC, v1] Випадок.
`;

function coverage(sources, tests) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'req-check-split-guards-'));
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  for (const [id, frs, acs] of sources) put(`docs/requirements/tst/${id}.md`, source(id, frs, acs));
  put('docs/requirements/tst/README.md', readme('TST', sources.map(([id]) => [id, 'Назва', 'PoC, v1', 'S'])));
  put('apps/web/budget.test.ts', tests);
  main(['--root', root, '--no-baseline', '--quiet', '--views'], () => {});
  const logs = [];
  main(['--root', root, '--no-baseline', '--quiet', '--coverage'], (l) => logs.push(l));
  fs.rmSync(root, { recursive: true, force: true });
  return logs.join('\n');
}
const row = (out, sid) => out.split('\n').find((l) => l.startsWith(`| ${sid} |`));
const FR = ['#. [PoC, v1] Перша вимога.'];

test('split line: the same text in another requirement is not covered', () => {
  const acs = [`#. [PoC, v1] ${AC}`];
  const out = coverage([['TST-18', FR, acs], ['TST-19', FR, acs]], 'it("TST-18@PoC AC 1", () => {});');
  assert.equal(row(out, 'TST-18@PoC'), '| TST-18@PoC | 0/1 | 1/1 | 0/1 | FR1, EC1 |');
  assert.equal(row(out, 'TST-19@PoC'), '| TST-19@PoC | 0/1 | 0/1 | 0/1 |');
});

test('split line: the same text of another kind (FR and AC) is not covered', () => {
  const out = coverage([['TST-18', [`#. [PoC, v1] ${AC}`], [`#. [PoC, v1] ${AC}`]]], 'it("TST-18@PoC AC 1", () => {});');
  assert.equal(row(out, 'TST-18@PoC'), '| TST-18@PoC | 0/1 | 1/1 | 0/1 | FR1, EC1 |');
});

test('split line: a twin of an FR a test names is not reported as derived through AC', () => {
  const out = coverage(
    [['TST-18', ['#. [лише PoC] Перша вимога.', '#. [v1] Перша вимога.'], [`#. [лише PoC] ${AC}`, `#. [v1] ${AC} (FR 1)`]]],
    'it("TST-18@PoC FR 1", () => {}); it("TST-18@PoC AC 1", () => {});',
  );
  assert.equal(row(out, 'TST-18@v1'), '| TST-18@v1 | 1/1 | 1/1 | 0/1 | EC1 |');
  assert.doesNotMatch(out, /FR покрито через AC\/EC/);
});

test('split line: a header line («Шкала:») with its own table in each release is not covered by its twin', () => {
  const frs = ['#. [лише PoC] Шкала:', '', '[лише PoC] | Розмір | 12 |', '', '#. [v1] Шкала:', '', '[v1] | Розмір | 16 |'];
  const out = coverage([['TST-18', frs, [`#. [PoC, v1] ${AC}`]]], 'it("TST-18@PoC FR 1", () => {});');
  assert.equal(row(out, 'TST-18@PoC'), '| TST-18@PoC | 1/1 | 0/1 | 0/1 | AC1, EC1 |');
  assert.equal(row(out, 'TST-18@v1'), '| TST-18@v1 | 0/1 | 0/1 | 0/1 |');
});
