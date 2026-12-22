// Release cloud C5e part 1 (CICD-05@cloud FR 4, FR 5, FR 6; CICD-08@cloud FR 3): the smoke test after the switch with
// the automatic way back, the manual code rollback without a schema rollback, and the release journal line of the
// delivery script. The release part runs against a fake `docker` (lib/release-harness.mjs); synthetic values only,
// nothing reaches a cloud, a registry, Docker or a database.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';
import { NEW, OLD, REPO, at, deploy, release } from '../lib/release-harness.mjs';

const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const stripShell = (t) => t.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const deployCode = stripShell(deploy);
const appCompose = stripShell(read('infra/server/compose.app.yaml'));
const caddyfile = stripShell(read('infra/server/Caddyfile'));
const SMOKE = /run --rm --no-deps -T smoke scripts\/smoke\.ts http:\/\/api-([ab]):8080 [0-9a-f]{7}$/;
const service = (name) => {
  const start = appCompose.search(new RegExp(`^ {2}${name}:$`, 'm'));
  assert.ok(start >= 0, `service ${name}`);
  const rest = appCompose.slice(start + 1);
  const end = rest.search(/^( {2}[a-z][\w-]*:|[a-z][\w-]*:)$/m);
  return end < 0 ? rest : rest.slice(0, end);
};

test('CICD-05@cloud FR 4: after the switch the smoke test runs against the new slot, after the worker and the scheduler, before the old slot stops; passed → the release is recorded with smoke ok', () => {
  const r = release();
  assert.equal(r.status, 0, r.log);
  const smoke = at(r.lines, SMOKE);
  assert.ok(smoke > at(r.lines, /^route: api-b$/) && smoke > at(r.lines, /up -d --no-deps worker scheduler$/), r.log);
  assert.equal(r.lines[smoke].match(SMOKE)[1], 'b', 'the new slot is tested, not the proxy or the old slot');
  assert.ok(at(r.lines, /stop api-a$/) > smoke, 'the old slot keeps running until the smoke test passed');
  assert.match(r.log, /^STATE smoke=ok /m);
  assert.match(r.lines.at(-1), /^RECORD ok /);
});

test('CICD-05@cloud FR 4: a failed smoke test goes back to the previous release automatically — route, worker and scheduler on the old image, the new slot stopped, the schema untouched', () => {
  const r = release({ env: { FAIL_SMOKE: '1' } });
  assert.equal(r.status, 1, r.log);
  const smoke = at(r.lines, SMOKE);
  const back = at(r.lines, /^route: api-a$/);
  assert.ok(smoke > at(r.lines, /^route: api-b$/) && back > smoke, `the route goes back after the failed smoke test\n${r.log}`);
  assert.ok(at(r.lines, /stop api-b$/) > back, 'the new slot stops after the way back');
  assert.equal(at(r.lines, /stop api-a$/), -1, 'the previous release is never stopped');
  assert.equal(r.live, 'a');
  assert.match(r.env, new RegExp(`^WS_API_IMAGE=${REPO}@${OLD}$`, 'm'), 'the worker and the scheduler run the old image again');
  assert.equal(r.lines.filter((l) => /migrate\.ts/.test(l)).length, 1, 'the migrations ran once and are not undone');
  assert.equal(r.current, '', 'the live release stays the previous one');
  assert.match(r.log, /^STATE smoke=failed /m);
  assert.match(r.lines.at(-1), /^RECORD failed: smoke, back to abc1234 restore=willowsum-abcdef0-/);
});

test('CICD-05@cloud FR 4: a failed smoke test of the first release fails closed — the proxy answers 503 again, the worker, the scheduler and the new slot stop', () => {
  const ok = release({ previous: '', slot: '' });
  assert.equal(ok.status, 0, ok.log);
  const r = release({ previous: '', slot: '', env: { FAIL_SMOKE: '1' } });
  assert.equal(r.status, 1, r.log);
  assert.equal(r.live, '', 'the untested release is not served');
  assert.match(r.route, /respond "Not deployed" 503/);
  const smoke = at(r.lines, /smoke\.ts/);
  assert.ok(at(r.lines, /stop worker scheduler$/) > smoke && at(r.lines, /stop api-a$/) > smoke, r.log);
  assert.equal(r.current, '');
  assert.match(r.lines.findLast((l) => l.startsWith('RECORD ')), /^RECORD failed: smoke, nothing to go back to; not served \(503\)/);
});

test('CICD-05@cloud FR 4: when the worker and the scheduler fail on the first release, the run fails closed too — 503, the new slot stopped', () => {
  const r = release({ previous: '', slot: '', env: { FAIL_ROLES_ONCE: '1' } });
  assert.equal(r.status, 1, r.log);
  assert.equal(r.live, '', 'the release that failed is not served');
  assert.match(r.route, /respond "Not deployed" 503/);
  assert.ok(at(r.lines, /stop api-a$/) >= 0, r.log);
  assert.equal(r.current, '');
  assert.match(r.lines.findLast((l) => l.startsWith('RECORD ')), /^RECORD failed, nothing to go back to; not served \(503\)/);
});

test('CICD-05@cloud FR 5: delivering the live digest again keeps the manual rollback target, a new image records the release it replaced', () => {
  const again = release({ digest: OLD, tag: 'abc1234', files: { previous: `1234567 ${NEW}\n` } });
  assert.equal(again.status, 0, again.log);
  assert.equal(again.previousFile, `1234567 ${NEW}\n`, 'the release before the live one is still the rollback target');
  const fresh = release();
  assert.equal(fresh.status, 0, fresh.log);
  assert.equal(fresh.previousFile, `abc1234 ${OLD}\n`, 'a new image records the release it replaced');
});

test('CICD-05@cloud FR 5, CICD-08@cloud FR 3: the manual rollback goes back to the release before the live one — no restore point, no migrations, the old image in the free slot, then the same switch and smoke test', () => {
  const r = release({ action: 'rollback', tag: 'abc1234', digest: '', previous: `abcdef0 ${NEW}`, slot: 'b', files: { previous: `abc1234 ${OLD}\n` } });
  assert.equal(r.status, 0, r.log);
  assert.equal(at(r.lines, /restore-point\.ts|migrate\.ts/), -1, 'no restore point and no migrations: the schema stays');
  assert.doesNotMatch(deployCode, /down-migrat|migrate[^\n]*(down|rollback|undo)|pg_restore|DROP /i, 'the delivery never rolls the schema back');
  const steps = [/up -d --no-deps api-a$/, /Health\.Status\}\} cid-api-a$/, /^route: api-a$/, /up -d --no-deps worker scheduler$/, SMOKE, /stop api-b$/, /^RECORD ok /];
  const order = steps.map((re) => at(r.lines, re));
  assert.ok(order.every((i) => i >= 0), `every step ran: ${JSON.stringify(order)}\n${r.log}`);
  assert.deepEqual([...order].sort((a, b) => a - b), order, `in this order:\n${r.log}`);
  assert.match(r.env, new RegExp(`^WS_API_IMAGE_A=${REPO}@${OLD}\nWS_API_IMAGE_B=${REPO}@${NEW}\nWS_API_IMAGE=${REPO}@${OLD}\n`));
  assert.match(r.log, new RegExp(`^STATE smoke=ok digest=${OLD}$`, 'm'), 'the digest comes from the server\'s own record');
  assert.equal(r.current, `abc1234 ${OLD}\n`);
  assert.equal(r.previousFile, '', 'one step back only: after a rollback there is no further rollback target');
  assert.equal(r.live, 'a');
});

test('CICD-05@cloud FR 5: a rollback is refused, with nothing changed, unless its tag names the release before the live one', () => {
  for (const [files, tag, why] of [
    [{}, 'abc1234', /no release to go back to/],
    [{ previous: `abc1234 ${OLD}\n` }, 'abc9999', /the release before the live one is abc1234, not abc9999/],
    [{ previous: `abc1234 ${OLD} x\n` }, 'abc1234', /no release to go back to/],
  ]) {
    const r = release({ action: 'rollback', tag, digest: '', previous: `abcdef0 ${NEW}`, slot: 'b', files });
    assert.equal(r.status, 1, r.log);
    assert.match(r.lines.at(-1), new RegExp(`^RECORD refused: ${why.source}`));
    assert.equal(at(r.lines, /^(compose|run|up|stop|exec|inspect|ps)|docker|route:/), -1, `no step ran\n${r.log}`);
    assert.equal(r.live, 'b');
  }
  const noLive = release({ action: 'rollback', tag: 'abc1234', digest: '', previous: '', slot: '', files: { previous: `abc1234 ${OLD}\n` } });
  assert.match(noLive.lines.at(-1), /^RECORD refused: no live release to roll back from/);
});

test('CICD-05@cloud FR 5: a rollback whose smoke test fails goes forward again to the release it left, the schema untouched', () => {
  const r = release({ action: 'rollback', tag: 'abc1234', digest: '', previous: `abcdef0 ${NEW}`, slot: 'b', files: { previous: `abc1234 ${OLD}\n` }, env: { FAIL_SMOKE: '1' } });
  assert.equal(r.status, 1, r.log);
  assert.ok(at(r.lines, /^route: api-b$/) > at(r.lines, /^route: api-a$/), r.log);
  assert.ok(at(r.lines, /stop api-a$/) > at(r.lines, /^route: api-b$/));
  assert.equal(r.live, 'b');
  assert.equal(r.previousFile, `abc1234 ${OLD}\n`, 'the rollback target stays for another try');
  assert.match(r.lines.at(-1), /^RECORD failed: smoke, back to abcdef0 /);
});

test('CICD-08@cloud FR 3: the rollback is one fixed action of the delivery script — `rollback` and a 7-character tag, nothing else — checked before any action', () => {
  const deployPath = path.join(REPO_ROOT, 'infra/server/deploy');
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-bin-'));
  fs.writeFileSync(path.join(bin, 'id'), '#!/bin/sh\necho 0\n', { mode: 0o755 });
  for (const tool of ['flock', 'docker', 'curl']) fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\necho "UNEXPECTED ${tool}" >&2\nexit 99\n`, { mode: 0o755 });
  try {
    for (const args of [['rollback'], ['rollback', 'ABC1234'], ['rollback', 'abc123'], ['rollback', '$(id)'], ['rollback', 'abc1234', OLD], ['rollback', `abc1234 ${OLD}`]]) {
      const r = spawnSync('bash', [deployPath, ...args], { env: { PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8' });
      assert.equal(r.status, 1, JSON.stringify(args));
      assert.match(r.stderr, /^ERROR: (usage|the tag)/, JSON.stringify(args));
      assert.doesNotMatch(r.stderr, /UNEXPECTED/, 'no lock, no docker, no network before the arguments are checked');
    }
  } finally {
    fs.rmSync(bin, { recursive: true });
  }
  assert.match(deployCode, /^\[ "\$action" = release \] \|\| rollback_target$/m, 'the rollback target is checked before the registry login');
  assert.ok(deployCode.indexOf('[ "$action" = release ] || rollback_target\n') < deployCode.indexOf('\nregistry_login\n'));
});

test('C5d follow-up: the live slot is the one the proxy route names — a stale `slot` file after an interrupted run cannot make the release replace the live slot', () => {
  const r = release({ slot: 'b', files: { slot: 'a\n' } });
  assert.equal(r.status, 0, r.log);
  assert.ok(at(r.lines, /up -d --no-deps api-a$/) >= 0, `the free slot (a) is started\n${r.log}`);
  assert.equal(at(r.lines, /up -d --no-deps api-b$/), -1, 'the live slot b is never recreated');
  assert.ok(at(r.lines, /stop api-b$/) > at(r.lines, SMOKE));
  assert.equal(r.live, 'a');
  assert.equal(r.slotFile, false, 'the old record of the slot is removed');
  assert.doesNotMatch(deployCode, /\$app\/slot"? *\)|cat "\$app\/slot"/, 'the script never reads a slot file');
});

test('C5d follow-up: from the in-place layout of C5c (a previous release, no slot in the route) the old `api` container is removed only after the new slot served and passed the smoke test', () => {
  const r = release({ slot: '' });
  assert.equal(r.status, 0, r.log);
  const orphans = r.lines.filter((l) => /--remove-orphans/.test(l));
  assert.equal(orphans.length, 1, r.log);
  assert.ok(at(r.lines, /--remove-orphans/) > at(r.lines, SMOKE), 'orphans go only after the smoke test');
  assert.equal(r.previousFile, `abc1234 ${OLD}\n`, 'the C5c release is the rollback target');
  const failed = release({ slot: '', env: { FAIL_SMOKE: '1' } });
  assert.equal(at(failed.lines, /--remove-orphans/), -1, 'a failed release never removes the old container');
});

test('C5d follow-up: only the API and the liveness probe are public through the proxy; the readiness probe (a database check) stays on the application network', () => {
  assert.match(caddyfile, /@app path \/v1\/\* \/health\/live\n/);
  assert.doesNotMatch(caddyfile, /\/health\/\*|\/health\/ready/);
});

test('CICD-05@cloud FR 4: the smoke step runs in the live image with the smoke account only — no database connection, no app configuration — and a missing smoke.env refuses the release before anything changes', () => {
  const smoke = service('smoke');
  assert.match(smoke, /image: \$\{WS_RELEASE_IMAGE:\?/);
  assert.match(smoke, /profiles: \["release"\]/, 'never started by `up`');
  assert.match(smoke, /restart: "no"/);
  assert.match(smoke, /env_file:\n\s+- path: \.\/smoke\.env\n\s+required: true\n/);
  assert.doesNotMatch(smoke, /api\.env|migrate\.env/);
  assert.equal([...appCompose.matchAll(/smoke\.env/g)].length, 2, 'smoke.env is named twice: by the smoke service and by smoke-account, which makes the account');
  assert.match(service('smoke-account'), /- path: \.\/smoke\.env\n/);
  const open = deployCode.indexOf('journal_open=1');
  assert.ok(deployCode.indexOf('[ -f "$app/smoke.env" ] || die') > open, 'the refusal is a journal line');
  assert.ok(deployCode.indexOf('[ -f "$app/smoke.env" ] || die') < deployCode.indexOf('\nregistry_login\n'));
});

test('CICD-05@cloud FR 6: the journal line names the action, the previous release, the restore point, the smoke result and how long the run took (the time of every rollback), the result last', () => {
  assert.match(deployCode, /printf '%s action=%s tag=%s digest=%s previous=%s restore=%s smoke=%s seconds=%s result=%s'/);
  assert.match(deployCode, /"\$\(\(\$\(date \+%s\) - started\)\)" "\$1"\)"/);
  assert.match(deployCode, /printf '%s\\n' "\$line" >>"\$journal"/);
  assert.match(deployCode, /say "release journal: \$line"/, 'the line is in the Run Command output too');
});
