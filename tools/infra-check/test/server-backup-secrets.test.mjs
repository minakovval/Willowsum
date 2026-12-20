// Release cloud C6b (NFR-16@cloud FR 3, FR 4 and the «Що і як копіюється» rows for files and secrets; ARC-06@cloud FR 5):
// the incremental copy of document and export files, the secrets package encrypted with the owner's public key, the
// recovery kit template. Synthetic data only; the age keys are generated for each test run and thrown away.
// Scripts run against temporary folders with a fake rclone that keeps the «bucket» in a folder. Nothing touches a cloud.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';

const DIR = path.join(REPO_ROOT, 'infra/server/backup');
const read = (name) => fs.readFileSync(path.join(DIR, name), 'utf8');
const ini = (text) => text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const FILES = path.join(DIR, 'files-sync');
const SECRETS = path.join(DIR, 'secrets-package');
const setup = ini(read('setup-backup.sh'));
const KIT = path.join(REPO_ROOT, 'docs/ops/recovery-kit.md');
const hasAge = spawnSync('age-keygen', ['--version']).status === 0;

const FAKE = `#!/usr/bin/env bash
set -eu
[ "\${FAKE_FAIL:-0}" = 1 ] && exit 1
src="$2"; dst="$3"; shift 3
list=""; args="$*"
while [ $# -gt 0 ]; do [ "$1" = --files-from-raw ] && list="$2"; shift; done
loc="\${dst#:oracleobjectstorage:}"; bucket="\${loc%%/*}"; prefix="\${loc#*/}"
printf 'CALL %s %s\\n' "$loc" "$args" >>"$FAKE_LOG"
while IFS= read -r f; do
  out="$FAKE_BUCKET/$bucket/$prefix/$f"
  if [ -e "$out" ]; then cmp -s "$src/$f" "$out" || { echo "immutable: $prefix/$f differs" >&2; exit 1; }; continue; fi
  mkdir -p "$(dirname "$out")"; cp "$src/$f" "$out"; printf 'PUT %s/%s/%s\\n' "$bucket" "$prefix" "$f" >>"$FAKE_LOG"
done <"$list"
`;

function sandbox({ enabled = '1', secretsBucket = 'willowsum-production-secrets-backup' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'c6b-'));
  const w = (rel, body) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  };
  fs.mkdirSync(path.join(root, 'bucket'));
  w('rclone', FAKE);
  fs.chmodSync(path.join(root, 'rclone'), 0o755);
  w('backup.env', `WS_BACKUP_ENABLED=${enabled}\nWS_BACKUP_BUCKET=willowsum-production-backups\nWS_BACKUP_REGION=eu-madrid-3\nWS_BACKUP_NAMESPACE=synthns\nWS_SECRETS_BUCKET=${secretsBucket}\nWS_FILES_DIR=${path.join(root, 'files')}\n`);
  const env = (extra) => ({
    PATH: process.env.PATH,
    WS_BACKUP_ENV: path.join(root, 'backup.env'),
    WS_BACKUP_STATE: path.join(root, 'state'),
    WS_RCLONE: path.join(root, 'rclone'),
    WS_SECRETS_SOURCES: path.join(root, 'src'),
    WS_SECRETS_RECIPIENT: path.join(root, 'recipient.pub'),
    FAKE_BUCKET: path.join(root, 'bucket'),
    FAKE_LOG: path.join(root, 'log'),
    ...extra,
  });
  const run = (script, extra = {}) => spawnSync('bash', [script], { encoding: 'utf8', env: env(extra) });
  const logLines = () => (fs.existsSync(path.join(root, 'log')) ? fs.readFileSync(path.join(root, 'log'), 'utf8').trim().split('\n') : []);
  const puts = () => logLines().filter((l) => l.startsWith('PUT ')).map((l) => l.slice(4));
  return { root, w, run, puts, logLines };
}

test('NFR-16@cloud FR 1 (files, every 5 min): the copy of document and export files runs on its own 5-minute timer as a closed-down unit', () => {
  assert.match(ini(read('willowsum-backup-files.timer')), /^OnCalendar=\*:0\/5$/m);
  const svc = ini(read('willowsum-backup-files.service'));
  assert.match(svc, /^ExecStart=\/opt\/willowsum\/files-sync$/m);
  for (const k of ['NoNewPrivileges=yes', 'ProtectSystem=strict', 'ProtectHome=yes', 'PrivateTmp=yes']) assert.match(svc, new RegExp(`^${k}$`, 'm'));
  assert.match(svc, /^ReadOnlyPaths=\/var\/lib\/willowsum\/files$/m, 'the copy cannot change the files it copies');
});

test('NFR-16@cloud FR 1 (files): only files changed since the last run go to the copy bucket, each under a new prefix, so nothing is overwritten', () => {
  const s = sandbox();
  s.w('files/doc/a.bin', 'aaa');
  s.w('files/export/b.csv', 'bbb');
  let r = s.run(FILES);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(s.puts().length, 2);
  assert.ok(s.puts().every((p) => /^willowsum-production-backups\/files\/\d{8}T\d{6}Z-\d+\//.test(p)));
  r = s.run(FILES);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(s.puts().length, 2, 'an unchanged folder sends nothing');
  s.w('files/doc/c.bin', 'ccc');
  fs.writeFileSync(path.join(s.root, 'files/doc/a.bin'), 'a2a2');
  r = s.run(FILES);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(s.puts().length, 4, 'the new and the changed file, not the unchanged one');
  assert.ok(s.logLines().every((l) => !/--delete|sync /.test(l)), 'never deletes or syncs: copy only');
  assert.match(fs.readFileSync(FILES, 'utf8'), /--immutable/);
});

test('NFR-16@cloud FR 1 (files): a failed send is not recorded and the files go again on the next run; with the switch off nothing is sent', () => {
  const s = sandbox();
  s.w('files/doc/a.bin', 'aaa');
  assert.notEqual(s.run(FILES, { FAKE_FAIL: '1' }).status, 0);
  assert.equal(s.puts().length, 0);
  assert.equal(s.run(FILES).status, 0);
  assert.equal(s.puts().length, 1);
  const off = sandbox({ enabled: '0' });
  off.w('files/doc/a.bin', 'aaa');
  const r = off.run(FILES);
  assert.equal(r.status, 0);
  assert.deepEqual(off.logLines(), []);
});

test('NFR-16@cloud FR 3 (secrets): the package is encrypted with the owner public key; the private key can be refused on the server', { skip: !hasAge }, () => {
  const s = sandbox();
  const keys = spawnSync('age-keygen', [], { encoding: 'utf8' });
  const priv = /^(AGE-SECRET-KEY-\S+)$/m.exec(keys.stdout)[1];
  const pub = /public key: (age1\S+)/.exec(keys.stderr + keys.stdout)[1];
  const secret = 'synthetic-secret-value-123';
  s.w('src/etc/willowsum/app.env', `TOKEN=${secret}\n`);
  s.w('recipient.pub', `${pub}\n`);
  const r = s.run(SECRETS);
  assert.equal(r.status, 0, r.stderr);
  const [put] = s.puts();
  assert.match(put, /^willowsum-production-secrets-backup\/secrets-package\/\d{8}T\d{6}Z-\d+\.tar\.age$/);
  const out = path.join(s.root, 'bucket', put);
  const raw = fs.readFileSync(out);
  assert.ok(!raw.includes(secret), 'no plain text in the uploaded object');
  assert.ok(!fs.readdirSync(s.root, { recursive: true }).some((f) => /\.tar$/.test(String(f))), 'no plain archive on disk');
  const idFile = path.join(s.root, 'id.key');
  fs.writeFileSync(idFile, `${priv}\n`);
  const dec = spawnSync('bash', ['-c', `age -d -i "${idFile}" "${out}" | tar -xO ./etc/willowsum/app.env 2>/dev/null || age -d -i "${idFile}" "${out}" | tar -xO etc/willowsum/app.env`], { encoding: 'utf8' });
  assert.match(dec.stdout, new RegExp(secret), 'the owner key opens it');
  // the private key in the recipient file is refused: it must never be on the server
  const bad = sandbox();
  bad.w('src/x', 'x');
  bad.w('recipient.pub', `${priv}\n`);
  const br = bad.run(SECRETS);
  assert.notEqual(br.status, 0);
  assert.match(br.stderr, /private key/);
  assert.deepEqual(bad.puts(), []);
});

test('NFR-16@cloud FR 3 (secrets): sent again only when the content changed or the day changed; a missing recipient stops before anything is read', { skip: !hasAge }, () => {
  const s = sandbox();
  const keys = spawnSync('age-keygen', [], { encoding: 'utf8' });
  s.w('recipient.pub', `${/public key: (age1\S+)/.exec(keys.stderr + keys.stdout)[1]}\n`);
  s.w('src/a.env', 'A=1\n');
  assert.equal(s.run(SECRETS).status, 0);
  assert.equal(s.run(SECRETS).status, 0);
  assert.equal(s.puts().length, 1, 'same content on the same day: not sent twice');
  s.w('src/a.env', 'A=2\n');
  assert.equal(s.run(SECRETS).status, 0);
  assert.equal(s.puts().length, 2, 'a change of a secret sends a new package');
  const none = sandbox();
  none.w('src/a.env', 'A=1\n');
  assert.notEqual(none.run(SECRETS).status, 0);
  assert.deepEqual(none.logLines(), []);
});

test('NFR-16@cloud FR 3: the secrets go to their own bucket, daily and after a change, with the server identity; no private key or passphrase text in the scripts', () => {
  const secrets = read('secrets-package');
  assert.match(secrets, /--oos-provider instance_principal_auth/);
  assert.match(secrets, /--immutable/);
  assert.match(secrets, /AGE-SECRET-KEY-/, 'it knows a private key and refuses it');
  assert.doesNotMatch(secrets, /age-keygen|AGE-SECRET-KEY-1[0-9a-z]{20}/, 'the server never makes or holds the private key');
  assert.match(ini(read('willowsum-secrets-package.timer')), /^OnCalendar=\*-\*-\* \d{2}:\d{2}:00 UTC$/m);
  const path_ = ini(read('willowsum-secrets-package.path'));
  assert.match(path_, /^PathChanged=\/etc\/willowsum\/backup\.env$/m);
  assert.match(path_, /^PathChanged=\/etc\/pgbackrest\/conf\.d\/willowsum-cipher\.conf$/m);
  assert.match(ini(read('willowsum-secrets-package.service')), /^ExecStart=\/opt\/willowsum\/secrets-package$/m);
  assert.match(ini(read('backup.env.example')), /^WS_SECRETS_BUCKET=willowsum-production-secrets-backup$/m);
});

test('NFR-16@cloud FR 3 / FR 4: the setup installs the new units and age behind the same switch, and the recipient file is the owner public key only', () => {
  for (const f of ['willowsum-backup-files.timer', 'willowsum-secrets-package.timer', 'willowsum-secrets-package.path']) assert.ok(setup.includes(f), f);
  assert.match(setup, /apt-get install -y -qq[^\n]* age/);
  assert.match(setup, /for p in files-sync secrets-package; do[^]*install -o root -g root -m 0755 "\$here\/\$p" "\/opt\/willowsum\/\$p"/);
  assert.match(setup, /secrets-recipient\.pub/);
  assert.doesNotMatch(setup, /age-keygen/);
});

test('NFR-16@cloud FR 4: the recovery kit template lists the private key, the secrets store address, its password and the read keys, with no real value, and points to OW7', () => {
  const kit = fs.readFileSync(KIT, 'utf8');
  for (const item of ['Приватний ключ пакета секретів', 'Адреса сховища секретів', 'Пароль сховища секретів', 'Ключі доступу на читання']) assert.ok(kit.includes(item), item);
  assert.match(kit, /OW7/);
  assert.match(kit, /менеджер паролів/i);
  assert.match(kit, /паперов/i);
  assert.doesNotMatch(kit, /AGE-SECRET-KEY-1\S{10,}|age1[0-9a-z]{50,}|ocid1\./, 'a template, not a kit');
  assert.match(kit, /<[^>]+>/, 'placeholders in angle brackets');
});
