// CICD-05@cloud FR 4, #2191: the delivery gives the database roles their logins itself. The release part of
// infra/server/deploy runs against the fake docker and a fake db-logins (../lib/release-harness.mjs); db-logins itself is
// tested in server-db-path.test.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';
import { NEW, OLD, at, deploy, release } from '../lib/release-harness.mjs';

test('CICD-05@cloud FR 4, #2191: passwords are checked before any change; new roles get a login after the migrations and before the smoke account and the new slot', () => {
  for (const extra of [{}, { previous: '', slot: '' }]) {
    const r = release(extra);
    assert.equal(r.status, 0, r.stderr);
    const order = [/^run --rm --network none --read-only --cap-drop=ALL --entrypoint cat \S+@sha256:0b0b\S* module-rules\.json$/, /^db-logins check accounts erasure-log$/,
      /restore-point\.ts/, /migrate\.ts/, /^db-logins new$/, /smoke-account\.ts/, / up -d --no-deps api-/].map((re) => at(r.lines, re));
    assert.ok(order.every((n, i) => n >= 0 && (i === 0 || n > order[i - 1])), `${order}\n${r.log}`);
  }
});

test('CICD-05@cloud FR 4, #2191: a refused password check stops the delivery before any change and the journal names the variable', () => {
  const r = release({ env: { FAIL_DB_CHECK: 'api.env has no WS_DB_PASSWORD_ERASURE_LOG (docs/ops/server-base.md, section 5)' } });
  assert.equal(r.status, 1);
  assert.match(r.log, /^RECORD refused: database passwords: api\.env has no WS_DB_PASSWORD_ERASURE_LOG \(docs\/ops\/server-base\.md, section 5\) /m);
  assert.doesNotMatch(r.log, /restore-point|migrate\.ts|db-logins new| up -d | stop |caddy reload/);
  assert.equal(r.env, '', 'the image lines of .env are not written');
  assert.equal(r.live, 'a');
});

test('CICD-05@cloud FR 4, #2191: the reason of a refused check reaches the journal as one line of plain characters', () => {
  const r = release({ env: { FAIL_DB_CHECK: 'odd `x` $y "z"\nRECORD ok' } });
  assert.equal(r.status, 1);
  assert.match(r.log, /^RECORD refused: database passwords: odd x y z RECORD ok /m);
  assert.doesNotMatch(r.log, /^RECORD ok/m);
});

test('CICD-05@cloud FR 4, #2191: setup.sh installs the login file root sources as root:root 0644', () => {
  const setup = fs.readFileSync(path.join(REPO_ROOT, 'infra/server/setup.sh'), 'utf8');
  assert.match(setup, /^cmp -s [^\n]*\|\| install -o root -g root -m 0644 "\$here\/registry-login\.sh" \/opt\/willowsum\/registry-login\.sh$/m);
});

test('CICD-05@cloud FR 4, #2191: an image whose module list cannot be read stops the delivery before any change', () => {
  const r = release({ env: { FAIL_MODULES: '1' } });
  assert.equal(r.status, 1);
  assert.match(r.log, /^RECORD refused: the module list of the image abcdef0 cannot be read /m);
  assert.doesNotMatch(r.log, /db-logins|restore-point|migrate\.ts| up -d /);
});

test('CICD-05@cloud FR 4, #2191: a db-logins failure after the migrations leaves the live release serving — no new slot, no switch, an alert', () => {
  const r = release({ env: { FAIL_DB_LOGINS: '1' } });
  assert.equal(r.status, 1);
  assert.match(r.lines.at(-1), /^RECORD failed: database logins; abc1234 still serves /);
  assert.match(r.log, /^ALERT .*database/m);
  assert.doesNotMatch(r.log, /smoke-account\.ts| up -d | stop |caddy reload/);
  assert.equal(r.live, 'a');
  assert.equal(r.current, '', 'the release is not recorded as delivered');
});

test('CICD-05@cloud FR 4, #2191: the manual rollback runs neither the check nor db-logins', () => {
  const r = release({ action: 'rollback', tag: 'abc1234', digest: '', previous: `abcdef0 ${NEW}`, slot: 'b', files: { previous: `abc1234 ${OLD}\n` }, env: { FAIL_DB_CHECK: 'x', FAIL_DB_LOGINS: '1' } });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.log, /db-logins|module-rules\.json/);
});

test('CICD-05@cloud FR 4, #2191: the delivery refuses a server without db-logins or the login file of setup.sh, and the image has the module list where it is read', () => {
  assert.match(deploy, /^\[ -r "\$registry_lib" \] \|\| die "missing \$registry_lib: copy the whole infra\/server folder and run setup\.sh again"$/m);
  assert.match(deploy, /^\[ -x "\$db_logins" \] \|\| die "missing \$db_logins: copy the whole infra\/server folder and run setup\.sh again"$/m);
  const dockerfile = fs.readFileSync(path.join(REPO_ROOT, 'apps/api/Dockerfile'), 'utf8');
  assert.match(dockerfile.slice(dockerfile.lastIndexOf('\nFROM ')), /^WORKDIR \/app\/apps\/api$/m);
  assert.ok(Object.keys(JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'apps/api/module-rules.json'), 'utf8')).modules).length > 0);
});
