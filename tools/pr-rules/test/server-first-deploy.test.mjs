// Створено: 2026-12-21 · Оновлено: 2026-12-22
// #2177: the first-deploy order of docs/ops/server-base.md (here, not in tools/infra-check: those tests read no docs/).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const read = (rel) => fs.readFileSync(new URL(`../../../${rel}`, import.meta.url), 'utf8');

test('CICD-05@cloud FR 4 (#2197): the first-deploy order runs the delivery, db-logins, the smoke account command, the flags and the delivery again, with the commands the integration test proves', () => {
  const order = read('docs/ops/server-base.md').split('Порядок першого розгортання')[1].split('Після зміни пароля')[0];
  const steps = ['WS_SMOKE_EMAIL=', 'Перша доставка', '/opt/willowsum/db-logins', 'run scripts/smoke-account.ts', 'run scripts/flags.ts', 'Запусти ту саму доставку ще раз', 'result=ok'];
  const at = steps.map((s) => order.indexOf(s));
  assert.deepEqual(at.filter((i) => i < 0), [], 'every step is there');
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'in this order');
  // The service the operator runs is the one of the delivery.
  assert.match(order, /run --rm --no-deps -T smoke-account "\$@"/);
  assert.match(read('infra/server/compose.app.yaml'), /^ {2}smoke-account:$/m);
  // The flags are exactly those after which the smoke test passes on a new database.
  const proven = [...read('apps/api/test/cicd05-smoke-account.it.test.ts').matchAll(/\["(rollout|test-space)", ([^\]]+)\]/g)]
    .map(([, command, args]) => `${command} ${args.replaceAll('"', '').replace('spaceId', '<id>').replaceAll(', ', ' ')}`);
  assert.equal(proven.length, 4);
  assert.deepEqual([...order.matchAll(/run scripts\/flags\.ts (.+?) --actor/g)].map((m) => m[1]), proven);
});
