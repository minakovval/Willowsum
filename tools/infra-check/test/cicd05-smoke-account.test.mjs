// CICD-05@cloud FR 4 (#2197): the delivery makes the smoke account with the new release's image before the switch.
// The release part runs against a fake `docker` (lib/release-harness.mjs); synthetic values only, nothing reaches a
// cloud, a registry, Docker or a database. The command itself: apps/api/test/cicd05-smoke-account.it.test.ts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';
import { NEW, OLD, at, release } from '../lib/release-harness.mjs';

const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const STEP = /run --rm --no-deps -T smoke-account scripts\/smoke-account\.ts$/;

test('CICD-05@cloud FR 4: the delivery makes the smoke account after the migrations and before the new slot starts and the proxy switches', () => {
  const r = release();
  assert.equal(r.status, 0, r.log);
  const step = at(r.lines, STEP);
  assert.ok(step > at(r.lines, /migrate\.ts$/), r.log);
  assert.ok(step < at(r.lines, /up -d --no-deps api-b$/) && step < at(r.lines, /^route: api-b$/), r.log);
});

test('CICD-05@cloud FR 4: a failed smoke account step changes nothing that serves — no new slot, no switch, the previous release recorded as serving, an alert', () => {
  const r = release({ env: { FAIL_SMOKE_ACCOUNT: '1' } });
  assert.equal(r.status, 1, r.log);
  assert.ok(at(r.lines, STEP) >= 0, r.log);
  assert.equal(at(r.lines, / up -d |^route: /), -1, r.log);
  assert.equal(r.live, 'a');
  assert.equal(r.current, '');
  assert.deepEqual(r.kinds, ['deploy-failed abcdef0']);
  assert.match(r.lines.at(-1), /^RECORD failed: smoke account; abc1234 still serves /);
});

test('CICD-05@cloud FR 4: a rollback does not run the step (the image it goes back to may have no such script)', () => {
  const r = release({ action: 'rollback', tag: 'abc1234', digest: '', previous: `abcdef0 ${NEW}`, slot: 'b', files: { previous: `abc1234 ${OLD}\n` } });
  assert.equal(r.status, 0, r.log);
  assert.equal(at(r.lines, /smoke-account/), -1, r.log);
});

test('CICD-05@cloud FR 4: the service runs in the released image with api.env and smoke.env only, and the image carries the command and scripts/flags.ts', () => {
  const compose = read('infra/server/compose.app.yaml').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  const block = /^ {2}smoke-account:\n((?: {4}.*\n)+)/m.exec(compose)?.[1] ?? '';
  assert.match(block, /image: \$\{WS_RELEASE_IMAGE:\?/);
  assert.match(block, /profiles: \["release"\]/);
  assert.deepEqual([...block.matchAll(/path: \.\/([\w.]+)/g)].map((m) => m[1]), ['api.env', 'smoke.env']);
  const dockerfile = read('apps/api/Dockerfile');
  assert.match(dockerfile, /^COPY apps\/api\/scripts\/smoke-account\.ts apps\/api\/scripts\/flags\.ts apps\/api\/scripts\/$/m);
  assert.match(dockerfile, /^COPY apps\/api\/scripts\/lib\/flags-cli\.ts apps\/api\/scripts\/lib\/$/m);
});
