// Створено: 2026-12-20 · Оновлено: 2026-12-20
// ARC-10@accounts FR1 (C11, Q-063 «а»): ADR-0017 names the same groups as apps/api/module-groups.json and states the
// connection counts before and after, with the security review required. Docs checks live here, not in apps/api.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const ROOT = new URL('../../../', import.meta.url).pathname;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('ARC-10@accounts FR1: ADR-0017 lists every module of module-groups.json and is in the ADR index', () => {
  const adr = read('docs/adr/0017-database-roles-per-module-group.md');
  const groups = JSON.parse(read('apps/api/module-groups.json'));
  for (const m of [...groups.solo, ...Object.values(groups.groups).flat()]) {
    assert.ok(adr.includes(`\`${m}\``), `ADR-0017 does not name module ${m}`);
  }
  for (const g of Object.keys(groups.groups)) assert.ok(adr.includes(`group_${g}`), `no role group_${g}`);
  assert.match(read('docs/adr/README.md'), /\[0017\]\(0017-database-roles-per-module-group\.md\)/);
});

test('ARC-10@accounts FR1: ADR-0017 gives connections before and after and asks for the security review', () => {
  const adr = read('docs/adr/0017-database-roles-per-module-group.md');
  const groups = JSON.parse(read('apps/api/module-groups.json'));
  const modules = new Set([...groups.solo, ...Object.values(groups.groups).flat()]).size;
  const roles = groups.solo.length + Object.keys(groups.groups).length;
  assert.ok(adr.includes(`| Пулів модулів у процесі | ${modules} | ${roles} `));
  assert.ok(adr.includes(`| ${modules * groups.poolSize} | ${roles * groups.poolSize} |`));
  assert.match(adr, /Рецензія безпеки \(вимагається до частини 2\)/);
  assert.match(adr, /Власник \(2026-12-10, відповідь «а» на Q-063/);
  assert.equal(groups.status, 'proposed');
});
