// Створено: 2026-12-21 · Оновлено: 2026-12-21
// #2177: the first-deploy order of docs/ops/server-base.md (here, not in tools/infra-check: those tests read no docs/).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const read = (rel) => fs.readFileSync(new URL(`../../../${rel}`, import.meta.url), 'utf8');

test('NFR-18 checklist, server (#2177): the first-deploy order says what the delivery after db-logins ends with while no smoke account exists', () => {
  const order = read('docs/ops/server-base.md').split('Порядок першого розгортання')[1].split('Після зміни пароля')[0];
  const last = order.slice(order.indexOf('/opt/willowsum/db-logins'));
  for (const fact of ['`smoke.env`', '`identity.sign-in`', '503', 'smoke=failed']) assert.ok(last.includes(fact), fact);
});
