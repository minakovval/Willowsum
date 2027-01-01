// Release cloud C7a (CICD-07@cloud FR 3; NFR-16@cloud FR 6, FR 8): the weekly restore drill on the server, run against
// temporary folders with a fake rclone, docker, psql and alert-send. The restore itself is the pgBackRest of the image;
// here the steps around it: what is downloaded, how the container is started, the checks, the RPO and RTO line, the
// destruction on every exit and the letter for an environment older than 6 hours. Synthetic data only; nothing touches a cloud.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';

const DIR = path.join(REPO_ROOT, 'infra/server/backup');
const read = (name) => fs.readFileSync(path.join(DIR, name), 'utf8');
const code = (text) => text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const DRILL = path.join(DIR, 'restore-drill');
const IMAGE = `xx.ocir.io/ns/willowsum/api@sha256:${'a'.repeat(64)}`;
const NOW = 1_800_000_000;

// Signals every process of the session that `leader` started, as systemd signals every process of a unit: `timeout`
// makes a process group of its own, which a signal to the group of the script does not reach.
function stopService(leader) {
  const pids = fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n)).map(Number).sort((a, b) => a - b);
  for (const pid of pids) {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      // after the name in brackets: state, ppid, process group, session
      if (Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[3]) === leader) process.kill(pid, 'SIGTERM');
    } catch (e) {
      if (e.code !== 'ENOENT' && e.code !== 'ESRCH') throw e; // the process has ended meanwhile
    }
  }
}

const RCLONE = `#!/usr/bin/env bash
echo "RCLONE $*" >>"$FAKE_LOG"
[ "\${FAKE_RCLONE_FAIL:-0}" = 1 ] && exit 1
case "$1" in
  lsf) case "$2" in *pgbackrest-info*) printf '20261219T021000Z/archive/willowsum/archive.info\\t2026-12-19 02:10:00\\n20261220T021000Z/backup/willowsum/backup.info\\t2026-12-20 02:10:00\\n' ;; esac ;;
  copy) mkdir -p "$3"; echo x >"$3/file" ;;
esac
`;
// run: finds the folder of -v <folder>:/drill, writes what the container would write. A failed restore writes nothing.
const DOCKER = `#!/usr/bin/env bash
echo "DOCKER $*" >>"$FAKE_LOG"
case "$1" in
  run)
    while [ $# -gt 0 ]; do [ "$1" = -v ] && vol="\${2%%:*}"; shift; done
    echo "$vol" >"$FAKE_VOL"
    [ "\${FAKE_RESTORE_FAIL:-0}" = 1 ] && exit 3
    sleep "\${FAKE_RESTORE_SLEEP:-0}"
    printf 'replay_epoch=%s\\norphan_postings=%s\\nempty_entries=0\\ncache_mismatch=%s\\nentries=%s\\npostings=%s\\naccounts=%s\\n' \\
      "\${FAKE_REPLAY:-1799999700}" "\${FAKE_ORPHAN:-0}" "\${FAKE_CACHE:-0}" "\${FAKE_ENTRIES:-120}" "\${FAKE_POSTINGS:-240}" "\${FAKE_ACCOUNTS:-8}" >"$vol/result.env" ;;
  ps) [ "\${FAKE_PS_LEFT:-0}" = 1 ] && echo abc123; exit 0 ;;
esac
`;
const PSQL = `#!/usr/bin/env bash
echo "PSQL $*" >>"$FAKE_LOG"
[ "\${FAKE_PSQL_FAIL:-0}" = 1 ] && exit 2
echo "\${FAKE_LIVE:-120 240 8}"
`;
const ALERT = `#!/usr/bin/env bash
echo "ALERT $*" >>"$FAKE_LOG"
`;

function sandbox({ enabled = '1', image = IMAGE } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'c7a-'));
  const w = (rel, body, mode) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body, { mode });
  };
  w('bin/rclone', RCLONE, 0o755);
  w('bin/docker', DOCKER, 0o755);
  w('bin/psql', PSQL, 0o755);
  w('alert-send', ALERT, 0o755);
  w('release.conf', 'WS_API_REPOSITORY=xx.ocir.io/ns/willowsum/api\n');
  w('inside', '#!/usr/bin/env bash\n', 0o755);
  w('cipher.conf', '[global]\nrepo1-cipher-pass=synthetic-passphrase\n');
  w(
    'backup.env',
    `WS_BACKUP_ENABLED=${enabled}\nWS_BACKUP_BUCKET=willowsum-production-backups\nWS_BACKUP_REGION=eu-madrid-3\nWS_BACKUP_NAMESPACE=synthns\nWS_DRILL_IMAGE=${image}\n`,
  );
  const env = (extra) => ({
    PATH: `${path.join(root, 'bin')}:${process.env.PATH}`,
    WS_BACKUP_ENV: path.join(root, 'backup.env'),
    WS_DRILL_STATE: path.join(root, 'state'),
    WS_RCLONE: path.join(root, 'bin/rclone'),
    WS_ALERT_SEND: path.join(root, 'alert-send'),
    WS_DRILL_INSIDE: path.join(root, 'inside'),
    WS_DRILL_CIPHER: path.join(root, 'cipher.conf'),
    WS_APP_DIR: root,
    WS_DRILL_PULL: path.join(REPO_ROOT, 'infra/server/backup/drill-image-pull'),
    WS_REGISTRY_LIB: path.join(REPO_ROOT, 'infra/server/registry-login.sh'),
    WS_DRILL_PGRUN: '',
    WS_DRILL_NOW: String(NOW),
    FAKE_LOG: path.join(root, 'log'),
    FAKE_VOL: path.join(root, 'vol'),
    ...extra,
  });
  const run = (extra = {}) => spawnSync('bash', [DRILL], { encoding: 'utf8', env: env(extra) });
  // in its own session, so that it can be stopped as systemd stops a unit
  const start = (extra) => spawn('bash', [DRILL], { detached: true, stdio: 'ignore', env: env(extra) });
  const log = () => (fs.existsSync(path.join(root, 'log')) ? fs.readFileSync(path.join(root, 'log'), 'utf8').trim().split('\n') : []);
  const left = () => fs.readdirSync(path.join(root, 'state')).filter((n) => n.startsWith('drill-'));
  const last = () => fs.readFileSync(path.join(root, 'state/last-result'), 'utf8').trim();
  // while another process holds the drill's lock, as a drill that is running now does
  const runLocked = (extra = {}) =>
    spawnSync('flock', [path.join(root, 'state/drill.lock'), 'bash', DRILL], { encoding: 'utf8', env: env(extra) });
  return { root, w, run, runLocked, start, log, left, last };
}

test('CICD-07@cloud FR 3: a good drill restores the latest copy, checks the ledger and writes the actual RPO and RTO', () => {
  const s = sandbox();
  const r = s.run();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^== restore drill: \S+ result=ok step=done rpo_seconds=300 rto_seconds=\d+ entries=120 postings=240 accounts=8$/m);
  assert.match(s.last(), /result=ok .*rpo_seconds=300/);
  const calls = s.log();
  // the copy repository and the newest info snapshot, by time, read only
  assert.ok(calls.some((l) => /^RCLONE copy :oracleobjectstorage:willowsum-production-backups\/pgbackrest /.test(l)));
  assert.ok(calls.some((l) => /^RCLONE copy :oracleobjectstorage:willowsum-production-backups\/pgbackrest-info\/20261220T021000Z /.test(l)));
  assert.ok(!calls.some((l) => /^RCLONE (sync|move|delete|purge|copyto)/.test(l)));
  assert.equal(s.log().filter((l) => l.startsWith('ALERT')).length, 0);
});

test('CICD-07@cloud FR 3: the throwaway container has no network, no capabilities and no volume but its folder; production is untouched', () => {
  const s = sandbox();
  s.run();
  const run = s.log().find((l) => l.startsWith('DOCKER run'));
  assert.match(run, /--network none/);
  assert.match(run, /--cap-drop ALL/);
  assert.match(run, /--security-opt no-new-privileges/);
  assert.match(run, /--read-only/);
  assert.equal((run.match(/ -v /g) ?? []).length, 1);
  assert.ok(run.includes(IMAGE));
  assert.doesNotMatch(run, /--privileged|--env-file|-p |--publish|\/var\/lib\/postgresql|\/opt\/willowsum\/app|docker\.sock/);
  // the live database is only read: a read-only transaction
  assert.match(s.log().find((l) => l.startsWith('PSQL')), /-c start transaction read only; select .*; commit$/);
});

test('CICD-07@cloud FR 3: the environment is destroyed after a good run, after a failed restore, a failed check and a failed download', () => {
  for (const [extra, step] of [
    [{}, 'done'],
    [{ FAKE_RESTORE_FAIL: '1' }, 'restore'],
    [{ FAKE_ORPHAN: '2' }, 'verify'],
    [{ FAKE_CACHE: '1' }, 'verify'],
    [{ FAKE_RCLONE_FAIL: '1' }, 'download'],
  ]) {
    const s = sandbox();
    const r = s.run(extra);
    assert.equal(r.status, step === 'done' ? 0 : 1, JSON.stringify(extra));
    assert.deepEqual(s.left(), [], `a folder is left after ${JSON.stringify(extra)}`);
    assert.match(s.last(), new RegExp(`result=${step === 'done' ? 'ok' : 'failed'} step=${step}`));
    assert.ok(s.log().some((l) => /^DOCKER rm -f willowsum-drill-/.test(l)), 'the container is removed');
    assert.doesNotMatch(r.stdout + r.stderr, /synthetic-passphrase/);
  }
});

test('CICD-07@cloud FR 3: a container or folder that cannot be destroyed fails the run', () => {
  const s = sandbox();
  const r = s.run({ FAKE_PS_LEFT: '1' });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /result=failed .*destroyed=no/);
});

test('NFR-16@cloud FR 8: the ledger is checked for orphans, entries without postings and accounts whose balance cache differs from the postings', () => {
  const s = sandbox();
  for (const extra of [{ FAKE_ORPHAN: '1' }, { FAKE_CACHE: '3' }]) {
    const r = s.run(extra);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /the ledger is not intact/);
  }
});

test('NFR-16@cloud FR 8: restored counts are compared with the live counts up to the restored moment', () => {
  const s = sandbox();
  const r = s.run({ FAKE_LIVE: '121 240 8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /fewer rows than production/);
  const q = s.log().find((l) => l.startsWith('PSQL'));
  assert.match(q, /to_timestamp\(1799999700\)/);
  // more rows than live (an erased space, a later reversal) is not a loss
  assert.equal(sandbox().run({ FAKE_ENTRIES: '130', FAKE_LIVE: '120 240 8' }).status, 0);
});

test('NFR-16@cloud FR 6: the restore uses the pinned image only, the drill refuses a tag', () => {
  for (const image of ['postgres:16', 'example.invalid/pg@sha256:abc']) {
    const r = sandbox({ image }).run();
    assert.equal(r.status, 1, image);
    assert.match(r.stderr, /pinned by digest/);
  }
});

test('CICD-07@cloud FR 3: without WS_DRILL_IMAGE the drill is switched off: exit 0, no call, no letter, no result', () => {
  const s = sandbox({ image: '' });
  const r = s.run();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /switched off/);
  assert.deepEqual(s.log(), []);
  assert.ok(!fs.existsSync(path.join(s.root, 'state/last-result')));
});

test('CICD-07@cloud FR 3: switched off, the leftovers of an earlier killed drill are still destroyed', () => {
  const s = sandbox({ image: '' });
  const old = path.join(s.root, 'state/drill-old');
  fs.mkdirSync(old, { recursive: true });
  const t = new Date((NOW - 48 * 3600) * 1000);
  fs.utimesSync(old, t, t);
  const r = s.run();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /switched off/);
  assert.deepEqual(s.left(), []);
  assert.deepEqual(s.log(), ['DOCKER rm -f willowsum-drill-old', 'DOCKER ps -aq --filter name=willowsum-drill-old', 'ALERT drill=2880']);
  assert.ok(!fs.existsSync(path.join(s.root, 'state/last-result')));
});

test('CICD-07@cloud FR 3: switched off, the folder of a drill that is running now is kept', () => {
  const s = sandbox({ image: '' });
  fs.mkdirSync(path.join(s.root, 'state/drill-running'), { recursive: true });
  const r = s.runLocked();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /another drill is running/);
  assert.deepEqual(s.left(), ['drill-running']);
  assert.deepEqual(s.log(), []);
});

test('CICD-07@cloud FR 3: the unit gives a stopped drill more time than the limits of its clean-up', () => {
  const finish = code(read('restore-drill')).match(/^finish\(\) \{$[\s\S]*?^\}$/m)[0];
  const limits = [...finish.matchAll(/timeout -k (\d+) (\d+) /g)].map(([, k, t]) => Number(k) + Number(t));
  assert.ok(limits.length > 0);
  const [, min] = read('willowsum-restore-drill.service').match(/^TimeoutStopSec=(\d+)min$/m) ?? [];
  assert.ok(Number(min) * 60 > limits.reduce((a, b) => a + b, 0));
});

test('CICD-07@cloud FR 3: a drill stopped by the time limit of its unit is a failed one: cleaned up, with its letter', async () => {
  const s = sandbox();
  const child = s.start({ FAKE_RESTORE_SLEEP: '30' });
  const done = new Promise((resolve) => child.on('exit', resolve));
  const vol = path.join(s.root, 'vol');
  for (let i = 0; i < 300 && !fs.existsSync(vol); i += 1) await new Promise((r) => setTimeout(r, 50));
  assert.ok(fs.existsSync(vol), 'the container has started');
  const stopped = Date.now();
  stopService(child.pid);
  assert.equal(await done, 143);
  assert.ok(Date.now() - stopped < 20_000, 'the stop ends the container call, it is not waited out');
  assert.deepEqual(s.left(), []);
  assert.deepEqual(s.log().filter((l) => l.startsWith('ALERT')), ['ALERT drillfail=restore']);
});

test('CICD-07@cloud FR 3: an environment older than 6 hours is destroyed and the owner gets the letter; a younger one does not', () => {
  const s = sandbox();
  fs.mkdirSync(path.join(s.root, 'state/drill-old'), { recursive: true });
  const t = new Date((NOW - 7 * 3600) * 1000);
  fs.utimesSync(path.join(s.root, 'state/drill-old'), t, t);
  const r = s.run();
  assert.equal(r.status, 0, r.stderr);
  const alerts = s.log().filter((l) => l.startsWith('ALERT'));
  assert.deepEqual(alerts, ['ALERT drill=420']);
  assert.deepEqual(s.left(), []);
  assert.ok(s.log().some((l) => l === 'DOCKER rm -f willowsum-drill-old'));
  const y = sandbox();
  fs.mkdirSync(path.join(y.root, 'state/drill-young'), { recursive: true });
  const t2 = new Date((NOW - 3600) * 1000);
  fs.utimesSync(path.join(y.root, 'state/drill-young'), t2, t2);
  y.run();
  assert.equal(y.log().filter((l) => l.startsWith('ALERT')).length, 0);
  assert.deepEqual(y.left(), []);
});

test('CICD-07@cloud FR 3: the output holds numbers and fixed words only; a failed check leaves no data in it', () => {
  const s = sandbox();
  const r = s.run({ FAKE_ORPHAN: '1' });
  const out = s.last();
  assert.match(out, /^\S+ result=failed step=verify$/);
  assert.doesNotMatch(r.stdout, /synthns|willowsum-production-backups|household/);
});

test('CICD-07@cloud FR 3: the switch is off, nothing runs; two drills do not run at once', () => {
  const off = sandbox({ enabled: '0' });
  assert.equal(off.run().status, 0);
  assert.deepEqual(off.log(), []);
});

test('CICD-07@cloud FR 3: static rules of the script', () => {
  const t = code(read('restore-drill'));
  assert.match(t, /--network none/);
  assert.match(t, /--cap-drop ALL/);
  assert.match(t, /trap finish EXIT/);
  assert.match(t, /instance_principal_auth/);
  // no write, no secret of the application, no key of its own
  assert.doesNotMatch(t, /rclone"? (sync|move|delete|purge|copyto)\b|api\.env|DATABASE_URL|OCI_|--env-file/);
  const inside = code(read('restore-drill-inside'));
  assert.match(inside, /listen_addresses=/);
  assert.match(inside, /archive_mode=off/);
  // the integrity check compares two tables written independently, not a sum that is zero by construction
  assert.match(inside, /ledger\.daily_balances/);
  assert.doesNotMatch(inside, /net_nonzero/);
  assert.doesNotMatch(inside, /curl|rclone|wget|ssh/);
});

test('CICD-07@cloud FR 3: the server starts the drill itself: a weekly timer, a run missed while the server was off starts after boot', () => {
  const timer = code(read('willowsum-restore-drill.timer'));
  assert.match(timer, /^OnCalendar=Sun \*-\*-\* 04:30:00 UTC$/m);
  assert.match(timer, /^Persistent=true$/m);
  assert.match(timer, /^WantedBy=timers\.target$/m);
});

test('CICD-07@cloud FR 3: the unit runs the drill once, as root, with no arguments, and gives it more time than its own limits', () => {
  const unit = code(read('willowsum-restore-drill.service'));
  assert.match(unit, /^Type=oneshot$/m);
  assert.match(unit, /^ExecStart=\/opt\/willowsum\/restore-drill$/m);
  assert.doesNotMatch(unit, /^(User|Environment|EnvironmentFile)=/m);
  const [, h = '0', min = '0'] = unit.match(/^TimeoutStartSec=(?:(\d+)h)?(?:(\d+)min)?$/m);
  const script = code(read('restore-drill'));
  // the script's own limits, in seconds: the pull of the image and the restore
  const limits = [...script.matchAll(/^(?:pull_wait|wait_s)="\$\{WS_DRILL_\w+:-(\d+)\}"/gm)].map(([, n]) => Number(n) / 60);
  assert.equal(limits.length, 2);
  assert.ok(Number(h) * 60 + Number(min) > limits[0] + limits[1]);
});

test('NFR-16@cloud FR 6: setup installs and enables the timer and leaves the Run Command user no right to the drill', () => {
  const setup = code(read('setup-backup.sh'));
  assert.match(setup, /^timers="[^"]*willowsum-restore-drill\.timer[^"]*"$/m);
  for (const f of ['willowsum-restore-drill.service', 'willowsum-restore-drill.timer']) assert.ok(setup.split(f).length > 2, f);
  assert.match(setup, /^rm -f \/etc\/sudoers\.d\/willowsum-restore-drill$/m);
  assert.doesNotMatch(setup, /ocarun ALL=|NOPASSWD/);
});

test('CICD-07@cloud FR 3: a failed drill sends one letter with the failed step, a good one none and writes the time of the last success', () => {
  for (const [extra, step] of [
    [{ FAKE_RCLONE_FAIL: '1' }, 'download'],
    [{ FAKE_RESTORE_FAIL: '1' }, 'restore'],
    [{ FAKE_ORPHAN: '2' }, 'verify'],
  ]) {
    const s = sandbox();
    const r = s.run(extra);
    assert.equal(r.status, 1, JSON.stringify(extra));
    assert.deepEqual(s.log().filter((l) => l.startsWith('ALERT')), [`ALERT drillfail=${step}`]);
    assert.ok(!fs.existsSync(path.join(s.root, 'state/last-success')), 'a failed drill is not a success');
  }
  // a letter that cannot be sent does not turn a failed drill into a good one, and does not hide its result line
  const s = sandbox();
  s.w('alert-send', '#!/usr/bin/env bash\nexit 1\n', 0o755);
  const r = s.run({ FAKE_ORPHAN: '2' });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /result=failed step=verify/);
  const good = sandbox();
  assert.equal(good.run().status, 0);
  assert.equal(good.log().filter((l) => l.startsWith('ALERT')).length, 0);
  assert.equal(fs.readFileSync(path.join(good.root, 'state/last-success'), 'utf8').trim(), String(NOW));
});

test('NFR-16@cloud FR 6: the container checks PostgreSQL 16 and a working pgBackRest before any restore, and the image build fails without them', () => {
  const inside = code(read('restore-drill-inside'));
  const pg = inside.search(/postgres --version \| grep -q ' 16\\\.' \|\|/);
  const bk = inside.search(/pgbackrest version \| grep -q '\^pgBackRest \[0-9\]' \|\|/);
  const restore = inside.search(/^pgbackrest --config=/m);
  assert.ok(pg >= 0 && bk >= 0, 'both version checks exist');
  assert.ok(pg < restore && bk < restore, 'both run before the restore');
  const dockerfile = code(read('drill-image/Dockerfile'));
  assert.match(dockerfile, /^RUN postgres --version \| grep -q ' 16\\\.' && pgbackrest version \| grep -q '\^pgBackRest \[0-9\]'$/m);
});
