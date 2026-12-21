// Release cloud C6c (NFR-16@cloud FR 5; CICD-07@cloud FR 2, FR 6): the check of the copies' age every 10 minutes and the
// letter to the owner. The check is run against temporary folders with a fake psql, pgbackrest and alert-send; the
// letter itself is tested in apps/api/scripts/lib/backup-alert.test.ts. Synthetic data only; nothing touches a cloud.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';

const DIR = path.join(REPO_ROOT, 'infra/server/backup');
const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const ini = (text) => text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const HEALTH = path.join(DIR, 'backup-health');
const NOW = 1_800_000_000;
const iso = (secondsAgo) => new Date((NOW - secondsAgo) * 1000).toISOString().replace('.000Z', 'Z');

const PSQL = `#!/usr/bin/env bash
[ "\${FAKE_PSQL_HANG:-0}" = 1 ] && exec sleep 30
case "$*" in *pg_logical_emit_message*) echo emit >>"$FAKE_LOG"; exit 0 ;; esac
[ "\${FAKE_PSQL_FAIL:-0}" = 1 ] && exit 2
echo "\${FAKE_WAL_EPOCH:-0}"
`;
const PGBACKREST = `#!/usr/bin/env bash
[ "\${FAKE_BASE_HANG:-0}" = 1 ] && exec sleep 30
[ "\${FAKE_BASE_STOP:-}" = none ] && { echo '[]'; exit 0; }
printf '[{"archive":[{"database":{"id":1},"id":"16-1","max":"000000010000000000000009","min":"000000010000000000000001"}],"backup":[{"archive":{"start":"000000010000000000000003","stop":"000000010000000000000004"},"label":"20261219-021500F","timestamp":{"start":%s,"stop":%s},"type":"full"}],"name":"willowsum","status":{"code":0}}]\\n' "$((\${FAKE_BASE_STOP} - 60))" "$FAKE_BASE_STOP"
`;
const ALERT = `#!/usr/bin/env bash
echo "ALERT $*" >>"$FAKE_LOG"
[ "\${FAKE_ALERT_FAIL:-0}" = 1 ] && exit 1
exit 0
`;

// Ages of a healthy server, in seconds: WAL 4 min, upload 3 min, files 2 min, base 20 h.
function sandbox({ enabled = '1', wal = 240, upload = 180, files = 120, base = 20 * 3600 } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'c6c-'));
  const w = (rel, body, mode) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body, { mode });
  };
  w('bin/psql', PSQL, 0o755);
  w('bin/pgbackrest', PGBACKREST, 0o755);
  w('alert-send', ALERT, 0o755);
  w('backup.env', `WS_BACKUP_ENABLED=${enabled}\nWS_BACKUP_NAMESPACE=synthns\n`);
  if (upload !== null) w('state/last-success', iso(upload) + '\n');
  if (files !== null) w('state/files-last-success', iso(files) + '\n');
  const defaults = { FAKE_WAL_EPOCH: String(NOW - wal), FAKE_BASE_STOP: String(NOW - base) };
  const run = (extra = {}) =>
    spawnSync('bash', [HEALTH], {
      encoding: 'utf8',
      env: {
        PATH: `${path.join(root, 'bin')}:${process.env.PATH}`,
        WS_BACKUP_ENV: path.join(root, 'backup.env'),
        WS_BACKUP_STATE: path.join(root, 'state'),
        WS_HEALTH_STATE: path.join(root, 'health'),
        WS_HEALTH_PGRUN: '',
        WS_HEALTH_NOW: String(NOW),
        WS_ALERT_SEND: path.join(root, 'alert-send'),
        FAKE_LOG: path.join(root, 'log'),
        ...defaults,
        ...extra,
      },
    });
  const log = () => (fs.existsSync(path.join(root, 'log')) ? fs.readFileSync(path.join(root, 'log'), 'utf8').trim().split('\n') : []);
  const alerts = () => log().filter((l) => l.startsWith('ALERT '));
  return { root, w, run, alerts, log };
}

test('NFR-16@cloud FR 5: fresh copies (WAL, upload, files, base) send no letter', () => {
  const s = sandbox();
  const r = s.run();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /ages in minutes: wal=4 upload=3 base=1200 files=2/);
  assert.deepEqual(s.alerts(), []);
});

test('NFR-16@cloud FR 5: the check writes a WAL record first, so an idle database still closes a segment', () => {
  const s = sandbox();
  s.run();
  assert.equal(s.log()[0], 'emit');
});

test('NFR-16@cloud FR 5: the last WAL segment older than 15 minutes gives one letter naming the kind and its age', () => {
  const s = sandbox({ wal: 16 * 60 + 5 });
  const r = s.run();
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(s.alerts(), ['ALERT wal=16']);
  // Exactly 15 minutes is fresh; a second more is older than 15 minutes (compared in seconds, not whole minutes).
  const edge = sandbox({ wal: 15 * 60 });
  assert.equal(edge.run().status, 0);
  assert.deepEqual(edge.alerts(), []);
  const over = sandbox({ wal: 15 * 60 + 1 });
  assert.equal(over.run().status, 0);
  assert.deepEqual(over.alerts(), ['ALERT wal=15']);
});

test('NFR-16@cloud FR 5 / CICD-07@cloud FR 2: the last send to the bucket and the last file copy older than 15 minutes each give a letter', () => {
  const s = sandbox({ upload: 40 * 60, files: 20 * 60 });
  s.run();
  assert.deepEqual(s.alerts(), ['ALERT upload=40 files=20']);
});

test('CICD-07@cloud FR 2: the base backup is stale after exactly 26 hours, in seconds', () => {
  const fresh = sandbox({ base: 26 * 3600 });
  fresh.run();
  assert.ok(!fresh.alerts().some((l) => l.includes('base=')));
  const over = sandbox({ base: 26 * 3600 + 1 });
  over.run();
  assert.deepEqual(over.alerts(), ['ALERT base=1560']);
});

test('CICD-07@cloud FR 2: the base backup is stale after 26 hours, not 15 minutes (it is daily)', () => {
  const ok = sandbox({ base: 25 * 3600 });
  assert.equal(ok.run().status, 0);
  assert.deepEqual(ok.alerts(), []);
  const s = sandbox({ base: 27 * 3600 });
  s.run();
  assert.deepEqual(s.alerts(), ['ALERT base=1620']);
});

test('NFR-16@cloud FR 5: an age that cannot be read counts as stale (no file, no archive time, no base copy, PostgreSQL down)', () => {
  const s = sandbox({ files: null });
  s.run({ FAKE_BASE_STOP: 'none', FAKE_PSQL_FAIL: '1' });
  assert.deepEqual(s.alerts(), ['ALERT wal=? base=? files=?']);
  const never = sandbox();
  never.run({ FAKE_WAL_EPOCH: '0' });
  assert.deepEqual(never.alerts(), ['ALERT wal=?']);
});

test('NFR-16@cloud FR 5: a hung psql or pgbackrest is an unreadable age: the run ends and the letter goes out', () => {
  const s = sandbox();
  const started = Date.now();
  const r = s.run({ FAKE_PSQL_HANG: '1', FAKE_BASE_HANG: '1', WS_HEALTH_TIMEOUT: '1' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(Date.now() - started < 15_000, 'the check does not wait for a hung command');
  assert.deepEqual(s.alerts(), ['ALERT wal=? base=?']);
  assert.match(ini(read('infra/server/backup/willowsum-backup-health.service')), /^TimeoutStartSec=\S+$/m);
});

test('CICD-07@cloud FR 6: one letter per set of stale kinds; again after 24 hours, or at once when the set changes; a fresh run ends it', () => {
  const s = sandbox({ wal: 3600 });
  s.run();
  s.run({ WS_HEALTH_NOW: String(NOW + 600), FAKE_WAL_EPOCH: String(NOW - 3600) });
  assert.equal(s.alerts().length, 1, 'the second run is silent');
  s.run({ WS_HEALTH_NOW: String(NOW + 600), FAKE_WAL_EPOCH: String(NOW - 3600), FAKE_BASE_STOP: String(NOW - 40 * 3600) });
  assert.equal(s.alerts().length, 2, 'a changed set is news');
  s.run({ WS_HEALTH_NOW: String(NOW + 86400 + 1000), FAKE_WAL_EPOCH: String(NOW - 3600), FAKE_BASE_STOP: String(NOW - 40 * 3600) });
  assert.equal(s.alerts().length, 3, 'a day later it is repeated');
  assert.ok(fs.existsSync(path.join(s.root, 'health/health.alerted')));
  const later = NOW + 90000;
  s.w('state/last-success', new Date((later - 60) * 1000).toISOString());
  s.w('state/files-last-success', new Date((later - 60) * 1000).toISOString());
  const fresh = s.run({ WS_HEALTH_NOW: String(NOW + 90000), FAKE_WAL_EPOCH: String(NOW + 90000 - 60), FAKE_BASE_STOP: String(NOW + 90000 - 3600) });
  assert.equal(fresh.status, 0);
  assert.ok(!fs.existsSync(path.join(s.root, 'health/health.alerted')), 'a fresh run ends the episode');
});

test('CICD-07@cloud FR 6: a letter that could not be sent fails the run and is tried again at the next one', () => {
  const s = sandbox({ wal: 3600 });
  const failed = s.run({ FAKE_ALERT_FAIL: '1' });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr + failed.stdout, /the letter was not sent/);
  assert.ok(!fs.existsSync(path.join(s.root, 'health/health.alerted')));
  assert.equal(s.run().status, 0);
  assert.equal(s.alerts().length, 2);
});

test('CICD-07@cloud FR 6: the letter carries only kinds and minutes: the script prints nothing else and the unit reads no secret', () => {
  const s = sandbox({ wal: 3600 });
  const r = s.run();
  for (const line of s.alerts()) assert.match(line, /^ALERT( (wal|upload|base|files)=(\d+|\?))+$/);
  assert.doesNotMatch(r.stdout + r.stderr, /synthns|@/);
});

test('NFR-16@cloud FR 5: with the copies off the check does nothing', () => {
  const s = sandbox({ enabled: '0', wal: 99999 });
  const r = s.run();
  assert.equal(r.status, 0);
  assert.deepEqual(s.log(), []);
});

test('NFR-16@cloud FR 5: the timer runs every 10 minutes, the unit and the installer are wired and the alert goes through the app\'s compose', () => {
  assert.match(ini(read('infra/server/backup/willowsum-backup-health.timer')), /^OnCalendar=\*:0\/10$/m);
  assert.match(ini(read('infra/server/backup/willowsum-backup-health.service')), /^ExecStart=\/opt\/willowsum\/backup-health$/m);
  const setup = ini(read('infra/server/backup/setup-backup.sh'));
  for (const f of ['backup-health', 'alert-send', 'willowsum-backup-health.service', 'willowsum-backup-health.timer']) assert.ok(setup.includes(f), f);
  const send = ini(read('infra/server/backup/alert-send'));
  assert.match(send, /run --rm --no-deps -T alert scripts\/backup-alert\.ts/);
  assert.match(ini(read('infra/server/compose.app.yaml')), /^ {2}alert:\n {4}<<: \*app\n {4}profiles: \["release"\]/m);
  assert.match(read('apps/api/Dockerfile'), /COPY apps\/api\/scripts\/backup-alert\.ts/);
});

test('NFR-16@cloud FR 5 (sec #2116): the root check never writes through a link planted in the postgres-owned upload folder', () => {
  const s = sandbox({ wal: 3600 });
  for (const name of ['health.lock', 'health.alerted']) {
    s.w(`victim-${name}`, 'precious\n');
    fs.symlinkSync(path.join(s.root, `victim-${name}`), path.join(s.root, 'state', name));
  }
  assert.equal(s.run().status, 0);
  assert.equal(s.alerts().length, 1);
  for (const name of ['health.lock', 'health.alerted']) assert.equal(fs.readFileSync(path.join(s.root, `victim-${name}`), 'utf8'), 'precious\n');
  assert.ok(fs.existsSync(path.join(s.root, 'health/health.alerted')));
  assert.equal(fs.statSync(path.join(s.root, 'health')).mode & 0o777, 0o700);
  // Its own folder as a link is refused, and nothing is sent.
  const t = sandbox({ wal: 3600 });
  fs.mkdirSync(path.join(t.root, 'elsewhere'));
  fs.symlinkSync(path.join(t.root, 'elsewhere'), path.join(t.root, 'health'));
  const r = t.run();
  assert.equal(r.status, 1);
  assert.deepEqual(t.alerts(), []);
  assert.deepEqual(fs.readdirSync(path.join(t.root, 'elsewhere')), []);
});

test('CICD-07@cloud FR 6 (sec #2116): the same set is repeated after 24 hours, not before', () => {
  const s = sandbox({ wal: 3600 });
  s.run();
  const at = (dt) => ({ WS_HEALTH_NOW: String(NOW + dt), FAKE_WAL_EPOCH: String(NOW - 3600) });
  const fresh = (dt) => {
    s.w('state/last-success', iso(60 - dt));
    s.w('state/files-last-success', iso(60 - dt));
  };
  fresh(86400 - 60);
  s.run({ ...at(86400 - 60), FAKE_BASE_STOP: String(NOW + 86400 - 3600) });
  assert.equal(s.alerts().length, 1, 'less than a day: silent');
  fresh(86400 + 60);
  s.run({ ...at(86400 + 60), FAKE_BASE_STOP: String(NOW + 86400 - 3600) });
  assert.deepEqual(s.alerts().slice(1), ['ALERT wal=1501'], 'a day later: the same set again');
});

test('NFR-16@cloud FR 5 (sec #2116): a time in the future is not an age: it counts as stale', () => {
  const s = sandbox();
  s.run({ FAKE_WAL_EPOCH: String(NOW + 3600) });
  assert.deepEqual(s.alerts(), ['ALERT wal=?']);
});

// C7a part 2 (CICD-07@cloud FR 3): «no successful drill for N hours» is the drill's own letter, checked once the drill is on.
const DRILL_IMAGE_LINE = `WS_DRILL_IMAGE=example.invalid/pg16-pgbackrest@sha256:${'a'.repeat(64)}\n`;
function drillSandbox({ image = true, success = null } = {}) {
  const s = sandbox();
  if (image) s.w('backup.env', `WS_BACKUP_ENABLED=1\nWS_BACKUP_NAMESPACE=synthns\n${DRILL_IMAGE_LINE}`);
  if (success !== null) s.w('drill/last-success', `${NOW - success}\n`);
  const env = { WS_DRILL_STATE: path.join(s.root, 'drill') };
  return { ...s, run: (extra = {}) => s.run({ ...env, ...extra }), drill: () => s.alerts().filter((l) => l.includes('nodrill')) };
}

test('CICD-07@cloud FR 3: no successful drill for more than 8 days gives the letter nodrill=<hours>, exactly 8 days none', () => {
  const edge = drillSandbox({ success: 8 * 86400 });
  assert.equal(edge.run().status, 0);
  assert.deepEqual(edge.drill(), []);
  const over = drillSandbox({ success: 8 * 86400 + 3600 });
  const r = over.run();
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(over.drill(), ['ALERT nodrill=193']);
  // the same letter is not repeated within 24 hours, and is sent again after a day
  over.run();
  assert.equal(over.drill().length, 1);
  over.run({ WS_HEALTH_NOW: String(NOW + 86400 + 1) });
  assert.equal(over.drill().length, 2);
});

test('CICD-07@cloud FR 3: a drill that never ran is an alarm only 8 days after the check first saw it switched on; switched off, never', () => {
  const fresh = drillSandbox();
  fresh.run();
  assert.deepEqual(fresh.drill(), []);
  assert.equal(fresh.run({ WS_HEALTH_NOW: String(NOW + 8 * 86400) }).status, 0);
  assert.deepEqual(fresh.drill(), []);
  fresh.run({ WS_HEALTH_NOW: String(NOW + 8 * 86400 + 7200) });
  assert.deepEqual(fresh.drill(), ['ALERT nodrill=194']);
  const off = drillSandbox({ image: false });
  off.run({ WS_HEALTH_NOW: String(NOW + 30 * 86400) });
  assert.deepEqual(off.drill(), []);
});

test('CICD-07@cloud FR 3: the drill letter is separate from the copies, and a failed one fails the unit after the copies are checked', () => {
  const s = drillSandbox({ success: 9 * 86400 });
  s.w('state/last-success', iso(40 * 60) + '\n');
  const r = s.run({ FAKE_ALERT_FAIL: '1' });
  assert.equal(r.status, 1);
  assert.deepEqual(s.alerts(), ['ALERT nodrill=216', 'ALERT upload=40']);
});

test('CICD-07@cloud FR 3: a drill environment older than 6 hours gives the letter drill=<minutes> between the weekly runs, once a day; exactly 6 hours none; the drill off, none', () => {
  const touch = (s, name, ageSeconds) => {
    s.w(`drill/${name}/x`, 'synthetic');
    const t = NOW - ageSeconds;
    fs.utimesSync(path.join(s.root, 'drill', name), t, t);
  };
  const leftover = (s) => s.alerts().filter((l) => /ALERT drill=/.test(l));
  const edge = drillSandbox({ success: 3600 });
  touch(edge, 'drill-20261220T000000Z-1', 6 * 3600);
  assert.equal(edge.run().status, 0);
  assert.deepEqual(leftover(edge), []);
  const old = drillSandbox({ success: 3600 });
  touch(old, 'drill-20261219T000000Z-1', 6 * 3600 + 60);
  touch(old, 'drill-20261220T000000Z-2', 7 * 3600);
  const r = old.run();
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(leftover(old), ['ALERT drill=420']);
  assert.ok(fs.existsSync(path.join(old.root, 'drill/drill-20261219T000000Z-1')), 'the check only looks: the weekly drill destroys it');
  old.run();
  assert.equal(leftover(old).length, 1);
  old.run({ WS_HEALTH_NOW: String(NOW + 86400 + 1) });
  assert.equal(leftover(old).length, 2);
  const off = drillSandbox({ image: false });
  touch(off, 'drill-20261219T000000Z-1', 9 * 3600);
  off.run();
  assert.deepEqual(leftover(off), []);
});

test('CICD-07@cloud FR 3: a sweep letter that is not sent fails the unit and is tried again; a removed environment clears the mark', () => {
  const s = drillSandbox({ success: 3600 });
  s.w('drill/drill-20261220T000000Z-1/x', 'synthetic');
  const t = NOW - 7 * 3600;
  fs.utimesSync(path.join(s.root, 'drill/drill-20261220T000000Z-1'), t, t);
  const leftover = () => s.alerts().filter((l) => /ALERT drill=/.test(l));
  assert.equal(s.run({ FAKE_ALERT_FAIL: '1' }).status, 1);
  assert.equal(s.run().status, 0);
  assert.deepEqual(leftover(), ['ALERT drill=420', 'ALERT drill=420']);
  fs.rmSync(path.join(s.root, 'drill/drill-20261220T000000Z-1'), { recursive: true });
  s.run();
  assert.equal(fs.existsSync(path.join(s.root, 'health/drill.leftover-alerted')), false);
  // a new leftover within 24 hours of the last letter is a new letter
  s.w('drill/drill-20261220T060000Z-2/x', 'synthetic');
  fs.utimesSync(path.join(s.root, 'drill/drill-20261220T060000Z-2'), t, t);
  s.run();
  assert.equal(leftover().length, 3);
});

test('CICD-07@cloud FR 3: a symlink named drill-* is not an environment', () => {
  const s = drillSandbox({ success: 3600 });
  s.w('old/x', 'synthetic');
  const t = NOW - 9 * 3600;
  fs.utimesSync(path.join(s.root, 'old'), t, t);
  fs.symlinkSync(path.join(s.root, 'old'), path.join(s.root, 'drill/drill-20261220T000000Z-1'));
  assert.equal(s.run().status, 0);
  assert.deepEqual(s.alerts().filter((l) => /ALERT drill=/.test(l)), []);
});

test('CICD-07@cloud FR 3 (sec #2149): turning the drill off clears the leftover mark, so turning it on again with an old environment is a new letter', () => {
  const s = drillSandbox({ success: 3600 });
  s.w('drill/drill-20261220T000000Z-1/x', 'synthetic');
  const t = NOW - 7 * 3600;
  fs.utimesSync(path.join(s.root, 'drill/drill-20261220T000000Z-1'), t, t);
  const leftover = () => s.alerts().filter((l) => /ALERT drill=/.test(l));
  const mark = path.join(s.root, 'health/drill.leftover-alerted');
  assert.equal(s.run().status, 0);
  assert.equal(leftover().length, 1);
  assert.equal(fs.existsSync(mark), true);
  s.w('backup.env', 'WS_BACKUP_ENABLED=1\nWS_BACKUP_NAMESPACE=synthns\n');
  assert.equal(s.run().status, 0);
  assert.equal(fs.existsSync(mark), false, 'no WS_DRILL_IMAGE: the mark is cleared');
  s.w('backup.env', `WS_BACKUP_ENABLED=1\nWS_BACKUP_NAMESPACE=synthns\n${DRILL_IMAGE_LINE}`);
  assert.equal(s.run().status, 0);
  assert.equal(leftover().length, 2, 'on again within 24 hours: the leftover is a new letter');
});
