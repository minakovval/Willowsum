// Security review of PR #2124 (release cloud C7a; CICD-07@cloud FR 3, NFR-16@cloud FR 8): the guards of the restore
// drill that the first suite did not kill when weakened — every ledger and count check, numbers only from the container
// into the live query, the read-only transaction, the lock, and a leftover that cannot be destroyed. Fake rclone, docker,
// psql, rm and alert-send in temporary folders; synthetic data only; nothing touches a cloud.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';

const DRILL = path.join(REPO_ROOT, 'infra/server/backup/restore-drill');
const IMAGE = `xx.ocir.io/ns/willowsum/api@sha256:${'b'.repeat(64)}`;
const NOW = 1_800_000_000;

const RCLONE = `#!/usr/bin/env bash
echo "RCLONE $*" >>"$FAKE_LOG"
case "$1" in
  lsf) printf '20261220T021000Z/backup/willowsum/backup.info\\t2026-12-20 02:10:00\\n' ;;
  copy) mkdir -p "$3"; echo x >"$3/file" ;;
esac
`;
// run: writes FAKE_RESULT as is when set, else a good result with the FAKE_* numbers.
const DOCKER = `#!/usr/bin/env bash
echo "DOCKER $*" >>"$FAKE_LOG"
case "$1" in
  run)
    while [ $# -gt 0 ]; do [ "$1" = -v ] && vol="\${2%%:*}"; shift; done
    sleep "\${FAKE_RESTORE_SLEEP:-0}"
    if [ -n "\${FAKE_RESULT:-}" ]; then printf '%b' "$FAKE_RESULT" >"$vol/result.env"; exit 0; fi
    printf 'replay_epoch=%s\\norphan_postings=0\\nempty_entries=%s\\ncache_mismatch=0\\nentries=120\\npostings=240\\naccounts=8\\n' \\
      "\${FAKE_REPLAY:-1799999700}" "\${FAKE_EMPTY:-0}" >"$vol/result.env" ;;
  ps) exit 0 ;;
esac
`;
const PSQL = `#!/usr/bin/env bash
echo "PSQL $*" >>"$FAKE_LOG"
echo "\${FAKE_LIVE:-120 240 8}"
`;
// rm -rf of a drill folder fails without removing it when FAKE_RM_FAIL=1 (a busy mount, an immutable file).
const RM = `#!/usr/bin/env bash
if [ "\${FAKE_RM_FAIL:-0}" = 1 ] && [ "$1" = -rf ]; then case "$2" in */drill-*) echo "RM-FAIL $2" >>"$FAKE_LOG"; exit 1 ;; esac; fi
exec /bin/rm "$@"
`;
const ALERT = `#!/usr/bin/env bash
echo "ALERT $*" >>"$FAKE_LOG"
`;

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sec2124-'));
  const w = (rel, body, mode) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body, { mode });
  };
  w('bin/rclone', RCLONE, 0o755);
  w('bin/docker', DOCKER, 0o755);
  w('bin/psql', PSQL, 0o755);
  w('bin/rm', RM, 0o755);
  w('alert-send', ALERT, 0o755);
  w('release.conf', 'WS_API_REPOSITORY=xx.ocir.io/ns/willowsum/api\n');
  w('inside', '#!/usr/bin/env bash\n', 0o755);
  w('cipher.conf', `[global]\nrepo1-cipher-pass=${['not', 'a', 'real', 'value'].join('-')}\n`);
  w(
    'backup.env',
    `WS_BACKUP_ENABLED=1\nWS_BACKUP_BUCKET=synthetic-backups\nWS_BACKUP_REGION=eu-madrid-3\nWS_BACKUP_NAMESPACE=synthns\nWS_DRILL_IMAGE=${IMAGE}\n`,
  );
  const env = (extra = {}) => ({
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
    ...extra,
  });
  const run = (extra) => spawnSync('bash', [DRILL], { encoding: 'utf8', env: env(extra) });
  const log = () => (fs.existsSync(path.join(root, 'log')) ? fs.readFileSync(path.join(root, 'log'), 'utf8').trim().split('\n') : []);
  const last = () => fs.readFileSync(path.join(root, 'state/last-result'), 'utf8').trim();
  return { root, env, run, log, last };
}

test('NFR-16@cloud FR 8: an entry without postings fails the drill', () => {
  const s = sandbox();
  const r = s.run({ FAKE_EMPTY: '1' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /the ledger is not intact/);
  assert.match(s.last(), /result=failed step=verify$/);
});

test('NFR-16@cloud FR 8: fewer restored postings or accounts than production held at that moment fails the drill', () => {
  for (const live of ['120 241 8', '120 240 9']) {
    const r = sandbox().run({ FAKE_LIVE: live });
    assert.equal(r.status, 1, live);
    assert.match(r.stderr, /fewer rows than production/, live);
  }
});

test('NFR-16@cloud FR 8: live counts that are not numbers fail the drill', () => {
  const r = sandbox().run({ FAKE_LIVE: 'x 240 8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /live counts are not numbers/);
});

test('NFR-16@cloud FR 8: a restored state without a point in time fails before the live database is read', () => {
  const s = sandbox();
  const r = s.run({ FAKE_REPLAY: '0' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no point in time/);
  assert.equal(s.log().filter((l) => l.startsWith('PSQL')).length, 0);
});

test('CICD-07@cloud FR 3: only numbers from the container reach the live query; anything else fails before it', () => {
  const good = 'orphan_postings=0\\nempty_entries=0\\ncache_mismatch=0\\nentries=120\\npostings=240\\naccounts=8\\n';
  for (const bad of [
    `replay_epoch=1799999700) or (select 1 from pg_sleep(0)\\n${good}`,
    `replay_epoch=1799999700\\n${good.replace('entries=120', 'entries=120;x')}`,
    `replay_epoch=1799999700\\n${good.replace('accounts=8\\n', '')}`,
  ]) {
    const s = sandbox();
    const r = s.run({ FAKE_RESULT: bad });
    assert.equal(r.status, 1, bad);
    assert.match(r.stderr, /the result is incomplete/, bad);
    assert.equal(s.log().filter((l) => l.startsWith('PSQL')).length, 0, bad);
  }
});

test('CICD-07@cloud FR 3: the live database is read in one read-only transaction', () => {
  const s = sandbox();
  assert.equal(s.run().status, 0);
  const q = s.log().find((l) => l.startsWith('PSQL'));
  // `set default_transaction_read_only` inside the same -c string does not cover the statement after it (one implicit
  // transaction already started): the transaction itself is opened read only.
  assert.match(q, /-c start transaction read only; select .*; commit$/);
  assert.doesNotMatch(q, /default_transaction_read_only/);
});

test('CICD-07@cloud FR 3: a second drill does not start while one is running', async () => {
  const s = sandbox();
  const first = spawn('bash', [DRILL], { env: s.env({ FAKE_RESTORE_SLEEP: '3' }) });
  const done = new Promise((resolve) => first.on('exit', resolve));
  for (let i = 0; i < 50 && !s.log().some((l) => l.startsWith('DOCKER run')); i += 1) await new Promise((r) => setTimeout(r, 100));
  const second = s.run();
  assert.equal(second.status, 0);
  assert.match(second.stdout, /another drill is running/);
  assert.equal(s.log().filter((l) => l.startsWith('DOCKER run')).length, 1);
  assert.equal(await done, 0);
});

test('CICD-07@cloud FR 3: a folder of this run that cannot be destroyed fails the run with a result line', () => {
  const s = sandbox();
  const r = s.run({ FAKE_RM_FAIL: '1' });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^== restore drill: \S+ result=failed step=done .*destroyed=no$/m);
  assert.match(s.last(), /result=failed .*destroyed=no$/);
});

test('CICD-07@cloud FR 3: an old leftover that cannot be destroyed still sends the letter and fails the run', () => {
  const s = sandbox();
  fs.mkdirSync(path.join(s.root, 'state/drill-old'), { recursive: true });
  const t = new Date((NOW - 7 * 3600) * 1000);
  fs.utimesSync(path.join(s.root, 'state/drill-old'), t, t);
  const r = s.run({ FAKE_RM_FAIL: '1' });
  assert.equal(r.status, 1);
  assert.deepEqual(s.log().filter((l) => l.startsWith('ALERT')), ['ALERT drill=420']);
  assert.match(s.last(), /result=failed step=leftover destroyed=no$/);
  assert.equal(s.log().filter((l) => l.startsWith('DOCKER run')).length, 0, 'no new drill next to a leftover');
});
