// Release cloud C8b (CICD-09@cloud FR 1; CICD-07@cloud FR 6; NFR-10): the alert hook of the deliveries sends the owner a
// letter about a failed deployment, migration or rollback, and the check of the copies does so when the copies stop
// (acceptance scenario 6). The shell scripts run against fakes; the letter itself is tested in
// apps/api/scripts/lib/ops-alert.test.ts. Synthetic data only; nothing touches a cloud.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';
import { NEW, release } from '../lib/release-harness.mjs';

const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const code = (t) => t.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const HOOK = path.join(REPO_ROOT, 'infra/server/alert-hook');
const SEND = path.join(REPO_ROOT, 'infra/server/backup/alert-send');
const HEALTH = path.join(REPO_ROOT, 'infra/server/backup/backup-health');

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'c8b-'));
}
const stub = (file, body) => fs.writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });

test('CICD-09@cloud FR 1: the hook passes the closed kind and the tag to alert-send and never the line of text', () => {
  const T = tmp();
  stub(path.join(T, 'send'), 'printf "SEND %s\\n" "$*" >>"$T/log"');
  const env = { PATH: process.env.PATH, T, WS_ALERT_SEND: path.join(T, 'send') };
  const r = spawnSync('bash', [HOOK, 'user@example.com paid 12.50 at /home/x'], {
    encoding: 'utf8',
    env: { ...env, WS_ALERT_KIND: 'rolled-back', WS_ALERT_TAG: 'abcdef0' },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(path.join(T, 'log'), 'utf8'), 'SEND event=rolled-back tag=abcdef0\n');
});

test('CICD-09@cloud FR 1: an unknown kind or a tag that is not a release tag is refused; a call without a kind sends nothing', () => {
  const T = tmp();
  stub(path.join(T, 'send'), 'echo SEND >>"$T/log"');
  const base = { PATH: process.env.PATH, T, WS_ALERT_SEND: path.join(T, 'send') };
  const run = (extra) => spawnSync('bash', [HOOK, 'text'], { encoding: 'utf8', env: { ...base, ...extra } });
  for (const bad of [
    { WS_ALERT_KIND: 'free text', WS_ALERT_TAG: 'abcdef0' },
    { WS_ALERT_KIND: 'rolled-back', WS_ALERT_TAG: 'abcdef0 Bcc: x' },
    { WS_ALERT_KIND: 'rolled-back', WS_ALERT_TAG: 'ABCDEF0' },
    { WS_ALERT_KIND: 'rolled-back' },
  ])
    assert.equal(run(bad).status, 2, JSON.stringify(bad));
  assert.equal(run({}).status, 0);
  assert.equal(fs.existsSync(path.join(T, 'log')), false, 'nothing was sent');
});

test('CICD-09@cloud FR 1: alert-send takes the delivery events to ops-alert.ts and the stale copies to backup-alert.ts, in the live image', () => {
  const T = tmp();
  fs.mkdirSync(path.join(T, 'app'));
  fs.writeFileSync(path.join(T, 'app/.env'), '');
  stub(path.join(T, 'docker'), 'printf "%s\\n" "$*" >>"$T/log"');
  const run = (...args) =>
    spawnSync('bash', [SEND, ...args], { encoding: 'utf8', env: { PATH: `${T}:${process.env.PATH}`, T, WS_APP_DIR: path.join(T, 'app') } });
  assert.equal(run('event=give-up', 'tag=abcdef0').status, 0);
  assert.equal(run('wal=22').status, 0);
  const [event, copy] = fs.readFileSync(path.join(T, 'log'), 'utf8').trim().split('\n');
  assert.match(event, /run --rm --no-deps -T alert scripts\/ops-alert\.ts event=give-up tag=abcdef0$/);
  assert.match(copy, /run --rm --no-deps -T alert scripts\/backup-alert\.ts wal=22$/);
});

test('CICD-07@cloud FR 6, CICD-09@cloud FR 1: failed migrations give a migration letter; the previous release keeps serving', () => {
  const r = release({ env: { FAIL_MIGRATE: '1' } });
  assert.equal(r.status, 1);
  assert.deepEqual(r.kinds, ['migration-failed abcdef0']);
});

test('CICD-09@cloud FR 1: a release that is not ready, one refused for want of a restore point, and one rolled back after a failed smoke test each give a letter', () => {
  assert.deepEqual(release({ env: { HEALTH_b: 'unhealthy' } }).kinds, ['deploy-failed abcdef0']);
  assert.deepEqual(release({ env: { FAIL_RP: '1' } }).kinds, ['deploy-failed abcdef0']);
  const smoke = release({ env: { FAIL_SMOKE: '1' } });
  assert.deepEqual(smoke.kinds, ['rolled-back abcdef0']);
});

test('CICD-09@cloud FR 1: when nothing is left to go back to the letter says «give-up» (503) or «give-up-open» (the proxy could not be closed)', () => {
  const closed = release({ slot: '', previous: '-', env: { FAIL_SMOKE: '1' } });
  assert.deepEqual(closed.kinds, ['give-up abcdef0']);
  const open = release({ slot: '', previous: '-', env: { FAIL_SMOKE: '1', FAIL_CLOSE: '1' } });
  assert.deepEqual(open.kinds, ['give-up-open abcdef0']);
});

test('CICD-09@cloud FR 1: a live release whose 5xx watch could not be started gives a «watch-blind» letter', () => {
  const r = release({ env: { FAIL_WATCH: '1' } });
  assert.equal(r.status, 0, r.log);
  assert.deepEqual(r.kinds, ['watch-blind abcdef0']);
});

test('CICD-09@cloud FR 1: a successful release sends no letter', () => {
  const r = release();
  assert.equal(r.status, 0, r.log);
  assert.deepEqual(r.kinds, []);
  assert.ok(r.log.includes(NEW));
});

test('CICD-09@cloud FR 1: the 5xx watch names its events — rolled-back, rollback-failed, watch-blind — and the hook is installed with the delivery', () => {
  const watch = code(read('infra/server/watch'));
  for (const kind of ['rolled-back', 'rollback-failed', 'watch-blind'])
    assert.match(watch, new RegExp(`WS_ALERT_KIND=${kind} WS_ALERT_TAG="\\$tag" alert "`), kind);
  const setup = code(read('infra/server/setup.sh'));
  assert.match(setup, /alert-hook/);
  assert.match(setup, /install -o root -g root -m 0755 "\$here\/alert-hook" \/opt\/willowsum\/app\/alert/);
  assert.match(read('apps/api/Dockerfile'), /^COPY apps\/api\/scripts\/ops-alert\.ts apps\/api\/scripts\/$/m);
  assert.match(read('apps/api/Dockerfile'), /^COPY apps\/api\/scripts\/lib\/ops-alert\.ts apps\/api\/scripts\/lib\/$/m);
});

test('CICD-09@cloud FR 1, CICD-07@cloud FR 6: the kinds of the hook, of alert-send\'s script and of the letter are one list', () => {
  const hook = read('infra/server/alert-hook').match(/\^\(([^)]+)\)\$/)[1].split('|').sort();
  const lib = [...read('apps/api/scripts/lib/ops-alert.ts').matchAll(/^ {2}"([a-z-]+)":/gm)].map((m) => m[1]).sort();
  assert.deepEqual(hook, lib);
});

// Acceptance scenario 6 (CICD-09; ARC-09): a deliberate stop of the copies gives the owner a letter. The real age check
// runs against a stopped upload (its last success is a day old) and the real alert-send hands the letter to the app's
// `alert` service in the release image, with the stale kind and its age as the only content.
test('CICD-09@cloud FR 1, CICD-07@cloud FR 6 (scenario 6): a deliberate stop of the copies ends in a letter through alert-send and the app\'s mail adapter', () => {
  const T = tmp();
  const NOW = 1_800_000_000;
  const iso = (ago) => new Date((NOW - ago) * 1000).toISOString().replace('.000Z', 'Z');
  fs.mkdirSync(path.join(T, 'bin'));
  fs.mkdirSync(path.join(T, 'state'));
  fs.mkdirSync(path.join(T, 'app'));
  fs.writeFileSync(path.join(T, 'app/.env'), '');
  fs.writeFileSync(path.join(T, 'backup.env'), 'WS_BACKUP_ENABLED=1\nWS_BACKUP_NAMESPACE=synthns\n');
  // The copies were running until the stop: the files copy is fresh, the send to the bucket stopped a day ago.
  fs.writeFileSync(path.join(T, 'state/last-success'), `${iso(86_400)}\n`);
  fs.writeFileSync(path.join(T, 'state/files-last-success'), `${iso(120)}\n`);
  stub(path.join(T, 'bin/psql'), `case "$*" in *pg_logical_emit_message*) exit 0;; esac; echo ${NOW - 240}`);
  stub(path.join(T, 'bin/pgbackrest'), `printf '[{"backup":[{"timestamp":{"stop":${NOW - 20 * 3600}}}]}]\\n'`);
  stub(path.join(T, 'bin/docker'), 'printf "%s\\n" "$*" >>"$T/log"');
  const send = spawnSync('bash', [HEALTH], {
    encoding: 'utf8',
    env: {
      PATH: `${path.join(T, 'bin')}:${process.env.PATH}`,
      T,
      WS_BACKUP_ENV: path.join(T, 'backup.env'),
      WS_BACKUP_STATE: path.join(T, 'state'),
      WS_HEALTH_STATE: path.join(T, 'health'),
      WS_HEALTH_PGRUN: '',
      WS_HEALTH_NOW: String(NOW),
      WS_ALERT_SEND: SEND,
      WS_APP_DIR: path.join(T, 'app'),
    },
  });
  assert.equal(send.status, 0, send.stderr + send.stdout);
  const calls = fs.readFileSync(path.join(T, 'log'), 'utf8').trim().split('\n');
  assert.equal(calls.length, 1, 'one letter');
  assert.match(calls[0], /run --rm --no-deps -T alert scripts\/backup-alert\.ts upload=1440$/);
});
