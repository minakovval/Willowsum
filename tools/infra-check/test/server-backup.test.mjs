// Release cloud C6a, part 1 (CICD-07@cloud FR 2, NFR-16@cloud FR 1, FR 2, ARC-06@PoC FR 5): WAL archiving, the daily
// full copy, encryption on the server before upload, two latest copies on the server, upload to the Madrid copy bucket
// without ever overwriting. Static rules on infra/server/backup, and backup-upload run against a synthetic repository
// with a fake rclone that keeps the «bucket» in a temporary folder. Nothing here touches the cloud or a server.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { OWNER_DIR, REPO_ROOT, code, resources } from '../lib/hcl.mjs';

const DIR = path.join(REPO_ROOT, 'infra/server/backup');
const read = (name) => fs.readFileSync(path.join(DIR, name), 'utf8');
const ini = (text) => text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const pgbr = ini(read('pgbackrest.conf'));
const pgconf = ini(read('postgresql-archive.conf'));
const setup = ini(read('setup-backup.sh'));
const upload = read('backup-upload');
const envExample = read('backup.env.example');
const UPLOAD = path.join(DIR, 'backup-upload');

// A fake rclone: `copy <src> :oracleobjectstorage:<bucket>/<prefix> --files-from-raw <list> …` copies each listed file
// into $FAKE_BUCKET/<prefix>/<file>; like --immutable with no overwrite permission, an existing object with other
// content fails the run. Every call is logged with its arguments and its list.
const FAKE = `#!/usr/bin/env bash
set -eu
[ "\${FAKE_FAIL:-0}" = 1 ] && exit 1
[ "$1" = copy ] || exit 2
src="$2"; dst="$3"; shift 3
list=""; args="$*"
while [ $# -gt 0 ]; do [ "$1" = --files-from-raw ] && list="$2"; shift; done
prefix="\${dst#:oracleobjectstorage:}"; prefix="\${prefix#*/}"
printf 'CALL %s %s\\n' "$prefix" "$args" >>"$FAKE_LOG"
# FAKE_DURING_SEND: a script run once, during the first send, as pgBackRest working at the same time.
if [ -n "\${FAKE_DURING_SEND:-}" ] && [ ! -e "$FAKE_DURING_SEND.done" ]; then bash "$FAKE_DURING_SEND"; : >"$FAKE_DURING_SEND.done"; fi
while IFS= read -r f; do
  out="$FAKE_BUCKET/$prefix/$f"
  if [ -e "$out" ]; then cmp -s "$src/$f" "$out" || { echo "immutable: $prefix/$f differs" >&2; exit 1; }; continue; fi
  mkdir -p "$(dirname "$out")"; cp "$src/$f" "$out"; printf 'PUT %s/%s\\n' "$prefix" "$f" >>"$FAKE_LOG"
done <"$list"
`;

function sandbox({ enabled = '1', region = 'eu-madrid-3', namespace = 'synthns' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'c6a-'));
  const repo = path.join(root, 'repo');
  const put = (rel, body = rel) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
  };
  fs.mkdirSync(path.join(root, 'bucket'));
  fs.writeFileSync(path.join(root, 'rclone'), FAKE, { mode: 0o755 });
  fs.writeFileSync(
    path.join(root, 'backup.env'),
    `WS_BACKUP_ENABLED=${enabled}\nWS_BACKUP_BUCKET=willowsum-production-backups\nWS_BACKUP_REGION=${region}\nWS_BACKUP_NAMESPACE=${namespace}\n`,
  );
  const run = (extra = {}) =>
    spawnSync('bash', [UPLOAD], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        WS_BACKUP_ENV: path.join(root, 'backup.env'),
        WS_BACKUP_REPO: repo,
        WS_BACKUP_STATE: path.join(root, 'state'),
        WS_RCLONE: path.join(root, 'rclone'),
        FAKE_BUCKET: path.join(root, 'bucket'),
        FAKE_LOG: path.join(root, 'log'),
        ...extra,
      },
    });
  const logLines = () => (fs.existsSync(path.join(root, 'log')) ? fs.readFileSync(path.join(root, 'log'), 'utf8').trim().split('\n') : []);
  const puts = () => logLines().filter((l) => l.startsWith('PUT ')).map((l) => l.slice(4));
  const bucket = (rel) => path.join(root, 'bucket', rel);
  return { root, repo, put, run, puts, logLines, bucket };
}

// A synthetic pgBackRest repository: archive info, two WAL segments, one finished full copy and one still running.
function seed(s) {
  s.put('archive/willowsum/archive.info', 'archive-info-1');
  s.put('archive/willowsum/archive.info.copy', 'archive-info-1');
  s.put('archive/willowsum/16-1/0000000100000000/000000010000000000000001-aaaa.zst');
  s.put('archive/willowsum/16-1/0000000100000000/000000010000000000000002-bbbb.zst');
  s.put('archive/willowsum/16-1/0000000100000000/000000010000000000000003-cccc.zst.tmp', 'partial');
  s.put('backup/willowsum/backup.info', 'backup-info-1');
  s.put('backup/willowsum/backup.info.copy', 'backup-info-1');
  s.put('backup/willowsum/20261219-021500F/pg_data/base/1/1259.zst');
  s.put('backup/willowsum/20261219-021500F/backup.manifest');
  s.put('backup/willowsum/20261219-021500F/backup.manifest.copy');
  s.put('backup/willowsum/backup.history/2026/20261219-021500F.manifest.gz');
  s.put('backup/willowsum/20261220-021500F/pg_data/base/1/1259.zst', 'running');
  s.put('backup/willowsum/20261220-021500F/backup.manifest.copy', 'running');
}

test('CICD-07@cloud FR 2: WAL is archived continuously through pgBackRest and a segment is closed at least every 5 minutes', () => {
  assert.match(pgconf, /^archive_mode = on$/m);
  assert.match(pgconf, /^wal_level = replica$/m);
  assert.match(pgconf, /^archive_command = 'pgbackrest --stanza=willowsum archive-push %p'$/m);
  const timeout = Number(/^archive_timeout = (\d+)$/m.exec(pgconf)?.[1]);
  assert.ok(timeout > 0 && timeout <= 300, 'archive_timeout ≤ 5 min');
  assert.match(setup, /show archive_timeout'\)" != 5min/, 'the setup refuses to start the timers until the 5-minute segment is in force');
});

test('CICD-07@cloud FR 2: the setup archives the first WAL segment (pgbackrest check, under set -e) before it starts the timers, so the first delivery finds an archived segment', () => {
  assert.match(setup, /^set -euo pipefail$/m, 'a failed check stops the script');
  const stanza = setup.indexOf('pgbackrest --stanza=willowsum stanza-create');
  const check = setup.search(/^sudo -u postgres pgbackrest --stanza=willowsum check$/m);
  const timers = setup.indexOf('systemctl enable --now');
  assert.ok(stanza > 0 && check > stanza, 'check after the stanza exists');
  assert.ok(timers > check, 'the timers start only after a segment reached the repository');
  assert.ok(setup.indexOf("show archive_mode") < check, 'check only once archive_mode is on');
});

test('CICD-07@cloud FR 2 / NFR-16@cloud FR 1: a full copy every day and an upload every 5 minutes, both as postgres, the upload also after each full copy', () => {
  const full = ini(read('willowsum-backup-full.timer'));
  const up = ini(read('willowsum-backup-upload.timer'));
  assert.match(full, /^OnCalendar=\*-\*-\* \d{2}:\d{2}:00 UTC$/m, 'once a day');
  assert.match(up, /^OnCalendar=\*:0\/5$/m, 'every 5 minutes');
  for (const t of [full, up]) assert.match(t, /^Persistent=true$/m, 'a missed run is made up after a reboot');
  const fullSvc = ini(read('willowsum-backup-full.service'));
  assert.match(fullSvc, /^ExecStart=\/usr\/bin\/pgbackrest --stanza=willowsum --type=full backup$/m);
  assert.match(fullSvc, /^ExecStartPost=\/opt\/willowsum\/backup-upload$/m);
  for (const s of [fullSvc, ini(read('willowsum-backup-upload.service'))]) {
    assert.match(s, /^User=postgres$/m);
    assert.match(s, /^NoNewPrivileges=yes$/m);
    assert.match(s, /^ProtectSystem=strict$/m);
  }
});

test('NFR-16@cloud FR 1 («на сервері зберігаються 2 останні») / ARC-06@PoC FR 5: two latest full copies stay on the server, older ones and their WAL expire locally', () => {
  assert.match(pgbr, /^repo1-retention-full-type=count$/m);
  assert.match(pgbr, /^repo1-retention-full=2$/m);
  assert.doesNotMatch(pgbr, /retention-archive|retention-diff|retention-history/, 'nothing keeps WAL or copies longer than the two full copies');
  assert.match(pgbr, /^repo1-path=\/var\/lib\/willowsum\/backup\/repo$/m);
});

test('CICD-07@cloud FR 2 / NFR-16@cloud FR 2: copies are encrypted on the server before upload; the passphrase is generated there, never in the repository, the bucket or the output', () => {
  assert.match(pgbr, /^repo1-cipher-type=aes-256-cbc$/m);
  assert.doesNotMatch(pgbr, /cipher-pass/, 'no passphrase in the committed configuration');
  assert.match(setup, /openssl rand -base64 48/);
  assert.match(setup, /write_if_changed "\$cipher" 0640 root:postgres/);
  assert.match(setup, /if \[ ! -s "\$cipher" \]/, 'made once, never replaced (a new one would make the old copies unreadable)');
  assert.doesNotMatch(setup, /(echo|printf|cat)[^\n|]*\$cipher"?\s*$/m, 'the passphrase is never printed by the script');
  assert.doesNotMatch(upload, /pgbackrest\/conf\.d|cipher|\/etc\/pgbackrest/, 'the upload reads only the encrypted repository');
  assert.match(code(upload), /find \. -type f/, 'it sends only files of the repository folder');
});

test('CICD-07@cloud FR 2 / Q-065 «а»: the copies go to the separate Madrid copy bucket of infra/start, with the server identity and no stored key', () => {
  assert.match(envExample, /^WS_BACKUP_BUCKET=willowsum-production-backups$/m);
  assert.match(envExample, /^WS_BACKUP_REGION=eu-madrid-3$/m);
  assert.match(envExample, /^WS_BACKUP_ENABLED=0$/m, 'off until the owner turns it on');
  assert.match(envExample, /^WS_BACKUP_NAMESPACE=$/m, 'no namespace in the repository');
  const bucket = resources('oci_objectstorage_bucket').find((b) => b.labels[1] === 'backups');
  assert.match(bucket.body, /name\s*=\s*"\$\{local\.name\}-backups"/, 'the same bucket (environment production)');
  assert.match(bucket.body, /retention_rules/, 'with the deletion protection');
  const access = fs.readFileSync(path.join(OWNER_DIR, 'access.tf'), 'utf8');
  assert.match(access, /bucket_backups[^\n]*OBJECT_CREATE[^\n]*OBJECT_INSPECT[^\n]*OBJECT_READ/);
  assert.match(upload, /--oos-provider instance_principal_auth/);
  assert.doesNotMatch(upload + setup, /access_key|secret_key|user_principal_auth|OCI_CLI_KEY|api_key|GITHUB|ghp_/i);
  assert.match(upload, /--immutable/);
});

test('CICD-07@cloud FR 2: the upload tool is pinned by sha256 and downloaded over HTTPS; pgBackRest comes from the signed Ubuntu archive', () => {
  assert.match(setup, /^rclone_sha256=[0-9a-f]{64}$/m);
  assert.match(setup, /curl -fsSL "https:\/\/downloads\.rclone\.org\//);
  assert.match(setup, /sha256sum -c --quiet - \|\| \{ rm -rf "\$tmp"; die/);
  assert.match(setup, /apt-get install -y -qq pgbackrest/);
  assert.doesNotMatch(setup, /http:\/\//);
});

test('CICD-07@cloud FR 2 (behind a switch): with WS_BACKUP_ENABLED not 1 the upload sends nothing and the setup only stops the timers', () => {
  const s = sandbox({ enabled: '0' });
  seed(s);
  const r = s.run();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /copies are off/);
  assert.deepEqual(s.logLines(), []);
  assert.match(setup, /!= 1 \]; then\n\s+for t in \$timers; do[^]*systemctl disable --now[^]*exit 0\n\s*fi/);
});

test('CICD-07@cloud FR 2: a region outside the EU or a missing namespace stops the upload before anything is sent', () => {
  for (const opts of [{ region: 'us-ashburn-1' }, { namespace: '' }]) {
    const s = sandbox(opts);
    seed(s);
    const r = s.run();
    assert.notEqual(r.status, 0);
    assert.deepEqual(s.logLines(), []);
  }
});

test('CICD-07@cloud FR 2 / NFR-16@cloud FR 1: finished copies and WAL go to pgbackrest/, a running copy and temporary files wait, the manifest goes after its files', () => {
  const s = sandbox();
  seed(s);
  const r = s.run();
  assert.equal(r.status, 0, r.stderr);
  const puts = s.puts();
  for (const f of [
    'archive/willowsum/16-1/0000000100000000/000000010000000000000001-aaaa.zst',
    'archive/willowsum/16-1/0000000100000000/000000010000000000000002-bbbb.zst',
    'backup/willowsum/20261219-021500F/pg_data/base/1/1259.zst',
    'backup/willowsum/20261219-021500F/backup.manifest',
    'backup/willowsum/backup.history/2026/20261219-021500F.manifest.gz',
  ]) assert.ok(puts.includes(`pgbackrest/${f}`), f);
  assert.ok(!puts.some((p) => p.includes('20261220-021500F')), 'the running copy is not sent');
  assert.ok(!puts.some((p) => p.endsWith('.tmp')), 'no temporary file');
  assert.ok(puts.indexOf('pgbackrest/backup/willowsum/20261219-021500F/backup.manifest') > puts.indexOf('pgbackrest/backup/willowsum/20261219-021500F/pg_data/base/1/1259.zst'));
  assert.ok(!puts.some((p) => p.startsWith('pgbackrest/') && /\.info(\.copy)?$/.test(p)), 'info files never under pgbackrest/');
  const calls = s.logLines().filter((l) => l.startsWith('CALL '));
  for (const c of calls) {
    assert.match(c, /--immutable/);
    assert.match(c, /--oos-region eu-madrid-3/);
    assert.match(c, /--oos-namespace synthns/);
  }
  // Once finished, the second copy follows on the next run; nothing already sent is sent again.
  s.put('backup/willowsum/20261220-021500F/pg_data/base/1/1259.zst', 'done');
  s.put('backup/willowsum/20261220-021500F/backup.manifest', 'done');
  const before = puts.length;
  assert.equal(s.run().status, 0);
  const second = s.puts().slice(before);
  assert.ok(second.includes('pgbackrest/backup/willowsum/20261220-021500F/backup.manifest'));
  assert.ok(second.every((p) => p.startsWith('pgbackrest/backup/willowsum/20261220-021500F/') || p.startsWith('pgbackrest-info/')), second.join('\n'));
});

test('CICD-07@cloud FR 2: the info files that pgBackRest rewrites go as a new snapshot only when changed, never over an earlier object', () => {
  const s = sandbox();
  seed(s);
  assert.equal(s.run().status, 0);
  const snaps = () => [...new Set(s.puts().filter((p) => p.startsWith('pgbackrest-info/')).map((p) => p.split('/')[1]))];
  assert.equal(snaps().length, 1);
  assert.ok(fs.existsSync(s.bucket(`pgbackrest-info/${snaps()[0]}/backup/willowsum/backup.info`)));
  spawnSync('sleep', ['1.1']); // a later second: a new snapshot would get a new name
  assert.equal(s.run().status, 0);
  assert.equal(snaps().length, 1, 'unchanged info: no new snapshot');
  spawnSync('sleep', ['1.1']);
  s.put('backup/willowsum/backup.info', 'backup-info-2');
  assert.equal(s.run().status, 0);
  assert.equal(snaps().length, 2, 'changed info: a second snapshot');
  assert.equal(fs.readFileSync(s.bucket(`pgbackrest-info/${snaps()[0]}/backup/willowsum/backup.info`), 'utf8'), 'backup-info-1', 'the first one unchanged');
  const lines = s.logLines();
  const lastInfo = lines.findLastIndex((l) => l.startsWith('PUT pgbackrest-info/'));
  const lastData = lines.findLastIndex((l) => l.startsWith('PUT pgbackrest/'));
  assert.ok(lastInfo > lastData, 'the snapshot goes after the files it names');
});

test('CICD-07@cloud FR 2: a failed upload is not recorded as sent and is retried; a local file that differs from the copy in the bucket fails the run', () => {
  const s = sandbox();
  seed(s);
  const failed = s.run({ FAKE_FAIL: '1' });
  assert.notEqual(failed.status, 0);
  assert.equal(fs.existsSync(path.join(s.root, 'state/last-success')), false);
  assert.equal(s.run().status, 0);
  assert.ok(s.puts().includes('pgbackrest/archive/willowsum/16-1/0000000100000000/000000010000000000000001-aaaa.zst'));
  assert.ok(fs.existsSync(path.join(s.root, 'state/last-success')));
  // Forget what was sent and change a file: the bucket copy must not be replaced.
  fs.rmSync(path.join(s.root, 'state/sent.list'));
  s.put('archive/willowsum/16-1/0000000100000000/000000010000000000000001-aaaa.zst', 'tampered');
  assert.notEqual(s.run().status, 0);
  assert.equal(
    fs.readFileSync(s.bucket('pgbackrest/archive/willowsum/16-1/0000000100000000/000000010000000000000001-aaaa.zst'), 'utf8'),
    'archive/willowsum/16-1/0000000100000000/000000010000000000000001-aaaa.zst',
  );
});

test('CICD-07@cloud FR 2: an info snapshot never names a copy whose files are not in the bucket yet, even when pgBackRest finishes a copy during the upload', () => {
  const s = sandbox();
  seed(s);
  const hook = path.join(s.root, 'during-send.sh');
  const r2 = (rel) => JSON.stringify(path.join(s.repo, rel));
  fs.writeFileSync(
    hook,
    [
      `printf done >${r2('backup/willowsum/20261220-021500F/pg_data/base/1/1259.zst')}`,
      `printf done >${r2('backup/willowsum/20261220-021500F/backup.manifest')}`,
      `printf backup-info-2 >${r2('backup/willowsum/backup.info')}`,
      `printf backup-info-2 >${r2('backup/willowsum/backup.info.copy')}`,
    ].join('\n'),
  );
  assert.equal(s.run({ FAKE_DURING_SEND: hook }).status, 0);
  const manifest = s.bucket('pgbackrest/backup/willowsum/20261220-021500F/backup.manifest');
  for (const snap of fs.readdirSync(s.bucket('pgbackrest-info'))) {
    const info = fs.readFileSync(s.bucket(`pgbackrest-info/${snap}/backup/willowsum/backup.info`), 'utf8');
    if (info === 'backup-info-2') assert.ok(fs.existsSync(manifest), `snapshot ${snap} names a copy not in the bucket`);
  }
  spawnSync('sleep', ['1.1']);
  assert.equal(s.run().status, 0);
  assert.ok(fs.existsSync(manifest), 'the finished copy follows on the next run');
  const latest = fs.readdirSync(s.bucket('pgbackrest-info')).sort().at(-1);
  assert.equal(fs.readFileSync(s.bucket(`pgbackrest-info/${latest}/backup/willowsum/backup.info`), 'utf8'), 'backup-info-2', 'and then the info that names it');
});

test('NFR-16@cloud FR 2: the programs root runs are root-owned, the repository and the upload state are closed to other users', () => {
  assert.match(setup, /install -o root -g root -m 0755 "\$tmp\/rclone-\$rclone_version-linux-arm64\/rclone" \/opt\/willowsum\/bin\/rclone/, 'postgres cannot replace the rclone that setup runs as root');
  assert.match(setup, /install -o root -g root -m 0755 "\$here\/backup-upload" \/opt\/willowsum\/backup-upload/);
  assert.match(setup, /install -d -m 0750 -o postgres -g postgres "\$base" "\$base\/repo" "\$base\/upload"/);
  assert.match(upload, /^umask 077$/m);
});
