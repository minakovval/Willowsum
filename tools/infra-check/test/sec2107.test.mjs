// Security review of PR #2107 (NFR-16@cloud FR 1 files, FR 3 secrets package): tests for guards the PR suite leaves
// unkilled (adapted to the bucket-to-bucket files copy: the symlink test of the local folder is moot). Synthetic data only; age keys are generated per run and thrown away; a fake rclone keeps the «bucket» in a
// folder and records the verb, the flags and the source folder as it is at upload time. Nothing touches a cloud.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';

const DIR = path.join(REPO_ROOT, 'infra/server/backup');
const FILES = path.join(DIR, 'files-sync');
const SECRETS = path.join(DIR, 'secrets-package');
const hasAge = spawnSync('age-keygen', ['--version']).status === 0;

// Like the PR's fake, plus: the verb ($1), a snapshot of the source folder at upload time, and real rclone's rule that a
// listed path whose last element is a symlink is skipped (rclone without -L does not follow it).
const FAKE = `#!/usr/bin/env bash
set -eu
verb="$1"; src="$2"; shift 2
if [ "$verb" = lsf ]; then
  loc="\${src#:oracleobjectstorage:}"
  printf 'CALL lsf %s\\n' "$loc" >>"$FAKE_LOG"
  if [ -d "$FAKE_BUCKET/$loc" ]; then (cd "$FAKE_BUCKET/$loc" && find . -type f -printf '%P\\n'); exit 0; fi # the copy bucket, plain lsf
  [ -d "$FAKE_SRC/$loc" ] && (cd "$FAKE_SRC/$loc" && find . -type f -printf '%P\\t%s\\t%T@\\n')
  exit 0
fi
dst="$1"; shift
srcloc="\${src#:oracleobjectstorage:}"
list=""; args="$*"
while [ $# -gt 0 ]; do [ "$1" = --files-from-raw ] && list="$2"; shift; done
loc="\${dst#:oracleobjectstorage:}"; bucket="\${loc%%/*}"; prefix="\${loc#*/}"
printf 'CALL %s %s %s\\n' "$verb" "$loc" "$args" >>"$FAKE_LOG"
[ -d "$src" ] && (cd "$src" && find . -mindepth 1 -printf 'SRC %P\\n') >>"$FAKE_LOG" || true
while IFS= read -r f; do
  if [ -d "$FAKE_SRC/$srcloc" ]; then from="$FAKE_SRC/$srcloc/$f"; else from="$src/$f"; fi
  [ -L "$from" ] && continue
  out="$FAKE_BUCKET/$bucket/$prefix/$f"
  mkdir -p "$(dirname "$out")"; cp "$from" "$out"; printf 'PUT %s/%s/%s\\n' "$bucket" "$prefix" "$f" >>"$FAKE_LOG"
done <"$list"
`;

function sandbox({ enabled = '1' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sec2107-'));
  const w = (rel, body) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  };
  fs.mkdirSync(path.join(root, 'bucket'));
  w('rclone', FAKE);
  fs.chmodSync(path.join(root, 'rclone'), 0o755);
  w('backup.env', `WS_BACKUP_ENABLED=${enabled}\nWS_BACKUP_BUCKET=willowsum-production-backups\nWS_BACKUP_REGION=eu-madrid-3\nWS_BACKUP_NAMESPACE=synthns\nWS_SECRETS_BUCKET=willowsum-production-secrets-backup\nWS_FILES_BUCKET=willowsum-production-files\n`);
  const run = (script) =>
    spawnSync('bash', [script], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        WS_BACKUP_ENV: path.join(root, 'backup.env'),
        WS_BACKUP_STATE: path.join(root, 'state'),
        WS_RCLONE: path.join(root, 'rclone'),
        WS_SECRETS_SOURCES: path.join(root, 'src'),
        WS_SECRETS_RECIPIENT: path.join(root, 'recipient.pub'),
        FAKE_BUCKET: path.join(root, 'bucket'),
        FAKE_SRC: path.join(root, 'src-buckets'),
        FAKE_LOG: path.join(root, 'log'),
      },
    });
  const log = () => (fs.existsSync(path.join(root, 'log')) ? fs.readFileSync(path.join(root, 'log'), 'utf8').trim().split('\n') : []);
  const puts = () => log().filter((l) => l.startsWith('PUT ')).map((l) => l.slice(4));
  return { root, w, run, log, puts };
}

const newKey = () => {
  const k = spawnSync('age-keygen', [], { encoding: 'utf8' });
  return { priv: /^(AGE-SECRET-KEY-\S+)$/m.exec(k.stdout)[1], pub: /public key: (age1\S+)/.exec(k.stderr + k.stdout)[1] };
};

test('NFR-16@cloud FR 1 (files): the upload verb is copy, never sync or move (no delete in the bucket)', () => {
  const s = sandbox();
  s.w('src-buckets/willowsum-production-files/spaces/doc/a.bin', 'aaa');
  assert.equal(s.run(FILES).status, 0);
  const calls = s.log().filter((l) => l.startsWith('CALL ') && !l.startsWith('CALL lsf '));
  assert.equal(calls.length, 1);
  assert.ok(s.log().some((l) => l.startsWith('CALL lsf ')), 'the source bucket is only listed and read');
  assert.match(calls[0], /^CALL copy willowsum-production-backups\/files\/\S+ .*--immutable/);
});

test('NFR-16@cloud FR 3 (secrets): at upload time the folder sent holds only the encrypted package and its list, never a plain archive', { skip: !hasAge }, () => {
  const s = sandbox();
  s.w('src/etc/willowsum/app.env', 'A=1\n');
  s.w('recipient.pub', `${newKey().pub}\n`);
  const r = s.run(SECRETS);
  assert.equal(r.status, 0, r.stderr);
  const src = s.log().filter((l) => l.startsWith('SRC ')).map((l) => l.slice(4)).sort();
  assert.equal(src.length, 2, src.join(','));
  assert.ok(src.includes('list'), src.join(','));
  assert.match(src.find((f) => f !== 'list'), /^\d{8}T\d{6}Z-\d+\.tar\.age$/);
  assert.match(s.log().find((l) => l.startsWith('CALL ')), /^CALL copy willowsum-production-secrets-backup\/secrets-package .*--immutable/);
});

test('NFR-16@cloud FR 3 (secrets): a recipient file with a second public key is refused (only the owner can open the package)', { skip: !hasAge }, () => {
  const s = sandbox();
  s.w('src/a.env', 'A=1\n');
  s.w('recipient.pub', `${newKey().pub}\n${newKey().pub}\n`);
  const r = s.run(SECRETS);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /exactly one age public key/);
  assert.deepEqual(s.log(), []);
});

test('NFR-16@cloud FR 3 (secrets): a private key anywhere in the recipient file, also in a comment, is refused', { skip: !hasAge }, () => {
  const s = sandbox();
  const k = newKey();
  s.w('src/a.env', 'A=1\n');
  s.w('recipient.pub', `${k.pub}\n# ${k.priv}\n`);
  const r = s.run(SECRETS);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /private key/);
  assert.deepEqual(s.log(), []);
});

test('NFR-16@cloud FR 3 (secrets): a lower-case private key in the recipient file is refused too', { skip: !hasAge }, () => {
  const s = sandbox();
  const k = newKey();
  s.w('src/a.env', 'A=1\n');
  s.w('recipient.pub', `${k.pub}\n# ${k.priv.toLowerCase()}\n`);
  const r = s.run(SECRETS);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /private key/);
  assert.deepEqual(s.log(), []);
});

test('NFR-16@cloud FR 3 (secrets): with the switch off nothing is packed or sent', { skip: !hasAge }, () => {
  const s = sandbox({ enabled: '0' });
  s.w('src/a.env', 'A=1\n');
  s.w('recipient.pub', `${newKey().pub}\n`);
  assert.equal(s.run(SECRETS).status, 0);
  assert.deepEqual(s.log(), []);
  assert.ok(!fs.existsSync(path.join(s.root, 'state')));
});

test('NFR-16@cloud FR 3 (secrets): the secrets unit is closed down like the files unit and may write only the copy state', () => {
  const svc = fs.readFileSync(path.join(DIR, 'willowsum-secrets-package.service'), 'utf8').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  for (const k of ['NoNewPrivileges=yes', 'ProtectSystem=strict', 'ProtectHome=yes', 'PrivateTmp=yes']) assert.match(svc, new RegExp(`^${k}$`, 'm'));
  assert.deepEqual(svc.match(/^ReadWritePaths=.*$/gm), ['ReadWritePaths=/var/lib/willowsum/backup']);
});

test('NFR-16@cloud FR 1 / FR 3: a region outside the EU stops both scripts before anything is sent', { skip: !hasAge }, () => {
  for (const script of [FILES, SECRETS]) {
    const s = sandbox();
    s.w('backup.env', fs.readFileSync(path.join(s.root, 'backup.env'), 'utf8').replace('eu-madrid-3', 'us-ashburn-1'));
    s.w('src-buckets/willowsum-production-files/spaces/a.bin', 'a');
    s.w('src/a.env', 'A=1\n');
    s.w('recipient.pub', `${newKey().pub}\n`);
    const r = s.run(script);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /EU region/);
    assert.deepEqual(s.log(), []);
  }
});
