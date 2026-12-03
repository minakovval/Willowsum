// The «не тестується» marker of a requirement item (owner decision 2026-12-03, SP standard, PR A1:
// docs/decisions/log/2026-12-03-owner-sp-standard-and-tracking.md, section 7). Tests are named by the items of the
// A1 brief: (1) the marker Step 0 put in the sources is recognised; (2) such items leave the untested count and get
// their own counter; (3) a test that names such an item fails --check-mentions; (4) the marker needs a type and a
// reason.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../index.mjs';
import { untestableOf, UNTESTABLE_TYPES } from '../lib/items.mjs';
import { card, readme } from './helpers.mjs';

const DECISION = 'Рішення власника (2026-12-03): схвалено стандарт SP і Крок 0 (docs/decisions/log/2026-12-03-owner-sp-standard-and-tracking.md).';

const source = ({ fr2 = `#. [PoC] Друга вимога. *Не тестується (D1): правило проєктування. ${DECISION}*`, ec = '- [PoC] Випадок.' } = {}) => `${card('TST-16', ['PoC'])}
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
${fr2}
#. [PoC] *Не тестується (D4): опис поділу відповідальності. ${DECISION}* Поділ відповідальності:
   продовження пункту.

**Критерії приймання**
#. [PoC] **Given** умова А **When** дія **Then** результат.

**Граничні випадки**
${ec}
`;

function fixture(opts, tests = 'it("TST-16@PoC FR 1: перша", () => {});\nit("TST-16@PoC AC1", () => {});\n') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'req-check-untestable-'));
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  put('docs/requirements/tst/TST-16.md', source(opts));
  put('docs/requirements/tst/README.md', readme('TST', [['TST-16', 'Назва', 'PoC', 'S']]));
  put('apps/web/budget.test.ts', tests);
  main(['--root', root, '--no-baseline', '--quiet', '--views'], () => {});
  return { root, put, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}
const run = (root, args) => {
  const logs = [];
  const code = main(['--root', root, '--no-baseline', '--quiet', ...args], (l) => logs.push(l));
  return { code, out: logs.join('\n') };
};

test('SP A1 item 1: the Step 0 wording is recognised at the end or at the start of an item, with its type and reason', () => {
  assert.deepEqual(UNTESTABLE_TYPES, ['D1', 'D2', 'D3', 'D4']);
  assert.deepEqual(untestableOf([`2. Друга вимога. *Не тестується (D1): правило проєктування; місце — процесний документ. ${DECISION}*`]), {
    type: 'D1',
    reason: 'правило проєктування; місце — процесний документ.',
  });
  assert.deepEqual(untestableOf([`3. [PoC] *Не тестується (D4): опис поділу відповідальності. ${DECISION}* Поділ відповідальності:`, '   - модуль А;']), {
    type: 'D4',
    reason: 'опис поділу відповідальності.',
  });
  // A reason without a following sentence is the whole note.
  assert.deepEqual(untestableOf(['- Випадок. *Не тестується (D2): функції в цьому релізі немає*']), { type: 'D2', reason: 'функції в цьому релізі немає' });
  // Plain prose, bold text or an italic note of another kind is not the marker.
  assert.equal(untestableOf(['1. Пункт, що не тестується вручну.']), null);
  assert.equal(untestableOf(['1. Пункт. *Примітка: інше.*']), null);
  assert.equal(untestableOf(['1. Пункт. **Не тестується** у цьому релізі.']), null);
});

test('SP A1 item 4: the marker without a type D1–D4 or without a reason is reported', () => {
  assert.match(untestableOf(['1. Пункт. *Не тестується: причина.*']).error, /type D1, D2, D3 or D4/);
  assert.match(untestableOf(['1. Пункт. *Не тестується (D7): причина.*']).error, /type D1, D2, D3 or D4/);
  assert.match(untestableOf(['1. Пункт. *Не тестується (D2):*']).error, /reason/);
  assert.match(untestableOf(['1. Пункт. *Не тестується (D2): . Рішення власника (2026-12-03): …*']).error, /reason/);
  assert.match(untestableOf(['1. Пункт. *Не тестується (D2) причина.*']).error, /«\*Не тестується \(Dn\): причина\. …\*»/);
  // Two markers in one item: which one counts is unclear.
  assert.match(untestableOf(['1. Пункт. *Не тестується (D1): а.* *Не тестується (D2): б.*']).error, /more than one/);
});

test('SP A1 item 4: req-check fails on a malformed marker in a source, at its source line', () => {
  const f = fixture({ fr2: '#. [PoC] Друга вимога. *Не тестується: причина без типу.*' });
  const r = run(f.root, []);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /docs\/requirements\/tst\/TST-16\.md:\d+.*TST-16@PoC: FR 2: .*type D1, D2, D3 or D4/);
  const ok = fixture();
  assert.equal(run(ok.root, []).code, 0);
  f.done();
  ok.done();
});

test('SP A1 item 2: marked items leave the untested count; --coverage keeps its lines and adds «не тестується: N»', () => {
  const f = fixture({ ec: `- [PoC] Випадок. *Не тестується (D2): функції в цьому релізі немає. ${DECISION}*` });
  const r = run(f.root, ['--coverage']);
  assert.equal(r.code, 0, r.out);
  // The per-release and per-slice lines keep their format; FR 2, FR 3 and EC 1 are not counted.
  assert.match(r.out, /^\| PoC \| 1 \| 1 \/ 1 \(100 %\) \| 1 \/ 1 \(100 %\) \| 0 \/ 0 \(—\) \|$/m);
  assert.match(r.out, /^\| TST-16@PoC \| 1\/1 \| 1\/1 \| 0\/0 \| — \|$/m);
  // The new counter is a line of its own, by type, and the marked items are listed.
  assert.match(r.out, /^PoC — не тестується: 3 \(D1: 1, D2: 1, D4: 1\)$/m);
  assert.match(r.out, /^## Items marked «не тестується» \(3\)$/m);
  assert.match(r.out, /^\| TST-16@PoC \| FR2 \| D1 \| правило проєктування\. \|$/m);
  assert.match(r.out, /^\| TST-16@PoC \| EC1 \| D2 \| функції в цьому релізі немає\. \|$/m);
  f.done();
});

test('SP A1 item 2: the coverage JSON and the traceability coverage.md carry the counter', () => {
  const f = fixture();
  let r = run(f.root, ['--coverage-json', 'out/coverage.json']);
  assert.equal(r.code, 0, r.out);
  const json = JSON.parse(fs.readFileSync(path.join(f.root, 'out/coverage.json'), 'utf8'));
  // The release rows keep their shape; the counter is a list of its own.
  const poc = json.releases.find((x) => x.release === 'PoC');
  assert.deepEqual(Object.keys(poc), ['release', 'slices', 'FR', 'AC', 'EC', 'items']);
  assert.deepEqual(poc.FR, { covered: 1, total: 1 });
  assert.deepEqual(json.untestable, [{ release: 'PoC', total: 2, byType: { D1: 1, D4: 1 } }]);
  r = run(f.root, ['--traceability', '--traceability-dir', 'out/trace']);
  assert.equal(r.code, 0, r.out);
  assert.match(fs.readFileSync(path.join(f.root, 'out/trace/coverage.md'), 'utf8'), /^не тестується: 2 \(D1: 1, D4: 1\)$/m);
  f.done();
});

test('SP A1 item 3: a test that names an item marked «не тестується» fails --check-mentions with file, line and the reason', () => {
  const f = fixture(undefined, 'it("TST-16@PoC FR 1: перша", () => {});\nit("TST-16@PoC FR 2: друга", () => {});\n');
  const r = run(f.root, ['--check-mentions']);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /apps\/web\/budget\.test\.ts:2.*TST-16@PoC FR2 is marked «не тестується» \(D1: правило проєктування\.\)/);
  assert.match(r.out, /1 test mentions name an item marked «не тестується»/);
  // Not counted as covered either.
  const c = run(f.root, ['--coverage']);
  assert.match(c.out, /^\| PoC \| 1 \| 1 \/ 1 \(100 %\)/m);
  f.done();
});
