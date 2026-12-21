// The copies of files expire 34 days after they are sent (infra/start/storage.tf), so files-sync sends an unchanged file
// again while it exists, and files-restore takes one copy per wanted key (issue #2179; NFR-16@cloud FR 1 «Файли документів
// і експортів», FR 5; NFR-03@cloud FR 5). The scripts run against a fake rclone that keeps the buckets in folders and logs
// the time of every object it writes; the 34-day expiry is applied by the test. Synthetic data only, nothing touches a cloud.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';

const DIR = path.join(REPO_ROOT, 'infra/server/backup');
const DAY = 86400;
const T0 = 1_800_000_000;
const KEEP = 34 * DAY; // copy_keep_days of the copy bucket
const SRC = 'willowsum-production-files';
const COPIES = 'willowsum-production-backups';

const FAKE = `#!/usr/bin/env bash
set -eu
verb="$1"; src="$2"; shift 2
src="\${src#:oracleobjectstorage:}"
if [ "$verb" = lsf ]; then
  [ -d "$FAKE_ROOT/$src" ] || exit 3
  case "$*" in *--format*) fmt='%P\\t%s\\t%T@\\n' ;; *) fmt='%P\\n' ;; esac
  (cd "$FAKE_ROOT/$src" && find . -type f -printf "$fmt")
  exit 0
fi
dst="\${1#:oracleobjectstorage:}"; shift
list=""
while [ $# -gt 0 ]; do [ "$1" = --files-from-raw ] && list="$2"; shift; done
[ "\${FAKE_FAIL:-0}" = 1 ] && exit 1
if [ -n "\${FAKE_FAIL_MATCH:-}" ] && grep -q "$FAKE_FAIL_MATCH" "$list"; then exit 1; fi
while IFS= read -r f; do
  mkdir -p "$(dirname "$FAKE_ROOT/$dst/$f")"; cp "$FAKE_ROOT/$src/$f" "$FAKE_ROOT/$dst/$f"
  printf '%s\\t%s\\n' "\${WS_FILES_NOW:-0}" "$dst/$f" >>"$FAKE_LOG"
done <"$list"
`;

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'copies-'));
  const w = (rel, body) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  };
  w('rclone', FAKE);
  fs.chmodSync(path.join(root, 'rclone'), 0o755);
  w('backup.env', `WS_BACKUP_ENABLED=1\nWS_BACKUP_BUCKET=${COPIES}\nWS_BACKUP_REGION=eu-madrid-3\nWS_BACKUP_NAMESPACE=synthns\nWS_FILES_BUCKET=${SRC}\n`);
  fs.mkdirSync(path.join(root, 'buckets', SRC), { recursive: true });
  fs.mkdirSync(path.join(root, 'buckets', COPIES), { recursive: true });
  const run = (script, args, extra) =>
    spawnSync('bash', [path.join(DIR, script), ...args], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, WS_BACKUP_ENV: path.join(root, 'backup.env'), WS_BACKUP_STATE: path.join(root, 'state'), WS_RCLONE: path.join(root, 'rclone'), FAKE_ROOT: path.join(root, 'buckets'), FAKE_LOG: path.join(root, 'log'), ...extra },
    });
  const sync = (now, extra = {}) => run('files-sync', [], { WS_FILES_NOW: String(now), ...extra });
  const add = (key, body = key) => w(`buckets/${SRC}/${key}`, body);
  const rm = (key) => fs.rmSync(path.join(root, 'buckets', SRC, key));
  // [time, key] of every object written to the copy bucket
  const puts = () =>
    (fs.existsSync(path.join(root, 'log')) ? fs.readFileSync(path.join(root, 'log'), 'utf8').trim().split('\n') : [])
      .map((l) => l.split('\t'))
      .filter(([, p]) => p.startsWith(`${COPIES}/`))
      .map(([t, p]) => ({ t: Number(t), key: p.slice(p.indexOf('/spaces/') + 1) }));
  const sentOf = (key) => puts().filter((p) => p.key === key).map((p) => p.t);
  const live = (key, at) => sentOf(key).filter((t) => t <= at && at < t + KEEP).length;
  const state = () => fs.readFileSync(path.join(root, 'state/files-sent.list'), 'utf8').trim().split('\n').filter(Boolean).map((l) => l.split('\t'));
  const stamp = () => (fs.existsSync(path.join(root, 'state/files-last-success')) ? fs.readFileSync(path.join(root, 'state/files-last-success'), 'utf8').trim() : null);
  const iso = (t) => new Date(t * 1000).toISOString().replace('.000Z', 'Z');
  return { root, w, run, sync, add, rm, puts, sentOf, live, state, stamp, iso };
}

const keys = (n) => Array.from({ length: n }, (_, i) => `spaces/s1/files/f${String(i).padStart(3, '0')}`);
const ok = (r) => assert.equal(r.status, 0, r.stdout + r.stderr);

test('NFR-16@cloud FR 1 (files) / NFR-03@cloud FR 5: an unchanged file always has a live copy, sent again after 20 to 24 days on days spread by path; a deleted file is never sent again and has none 35 days later', () => {
  const s = sandbox();
  const all = keys(20);
  all.forEach((k) => s.add(k));
  const [gone] = all;
  for (let d = 0; d <= 100; d++) {
    if (d === 50) s.rm(gone);
    ok(s.sync(T0 + d * DAY));
    for (const k of all) if (k !== gone || d < 50) assert.ok(s.live(k, T0 + d * DAY) >= 1, `${k} on day ${d}`);
    assert.equal(s.stamp(), s.iso(T0 + d * DAY));
  }
  assert.equal(s.live(gone, T0 + (50 + 35) * DAY), 0);
  assert.ok(s.sentOf(gone).every((t) => t < T0 + 50 * DAY));
  const second = all.slice(1).map((k) => (s.sentOf(k)[1] - T0) / DAY);
  assert.ok(second.every((d) => d >= 20 && d <= 24), `${second}`);
  assert.ok(new Set(second).size > 1, 'not all on one day');
});

test('NFR-16@cloud FR 1 (files): ten days of failed sends, starting when the first files are due again, leave no file without a copy', () => {
  const s = sandbox();
  const all = keys(20);
  all.forEach((k) => s.add(k));
  for (let d = 0; d <= 40; d++) {
    const r = s.sync(T0 + d * DAY, { FAKE_FAIL: d >= 20 && d < 30 ? '1' : '0' });
    if (d < 20 || d >= 30) ok(r);
    for (const k of all) assert.ok(s.live(k, T0 + d * DAY) >= 1, `${k} on day ${d}`);
  }
});

test('NFR-16@cloud FR 1 (files): the send time in the state moves only after the send succeeded', () => {
  const s = sandbox();
  s.add('spaces/s1/files/a');
  ok(s.sync(T0));
  assert.notEqual(s.sync(T0 + 25 * DAY, { FAKE_FAIL: '1' }).status, 0);
  assert.equal(s.state()[0][3], String(T0));
  ok(s.sync(T0 + 25 * DAY + 300));
  assert.equal(s.state()[0][3], String(T0 + 25 * DAY + 300));
});

test('NFR-16@cloud FR 1 (files): a state line without a send time (the older format) or with a time in the future counts as no copy: the file is sent again', () => {
  const s = sandbox();
  s.add('spaces/s1/files/a');
  s.add('spaces/s1/files/b');
  ok(s.sync(T0));
  const [a, b] = s.state();
  s.w('state/files-sent.list', `${a.slice(0, 3).join('\t')}\n${[...b.slice(0, 3), T0 + 90 * DAY].join('\t')}\n`);
  assert.notEqual(s.sync(T0 + DAY, { FAKE_FAIL: '1' }).status, 0);
  assert.equal(s.stamp(), s.iso(T0), 'not green while the copies are unknown');
  ok(s.sync(T0 + DAY + 300));
  assert.equal(s.puts().length, 4);
});

test('NFR-16@cloud FR 5 (files): no success stamp while an existing file has no copy younger than 27 days, even when every send of the run succeeded; the capped resends go oldest first', () => {
  const s = sandbox();
  const [a, b, c] = keys(3);
  const cap = { WS_FILES_RESEND_MIN: '1' };
  s.add(a);
  ok(s.sync(T0, cap));
  s.add(b);
  ok(s.sync(T0 + 60, cap));
  s.add(c);
  ok(s.sync(T0 + 120, cap));
  const late = T0 + 28 * DAY;
  for (const [i, key] of [a, b].entries()) {
    const r = s.sync(late + i * 300, cap);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /without a fresh copy/);
    assert.equal(s.puts().at(-1).key, key, 'the oldest copy first');
    assert.equal(s.stamp(), s.iso(T0 + 120), 'the stamp stays old, so backup-health raises the alarm');
  }
  ok(s.sync(late + 600, cap));
  assert.equal(s.stamp(), s.iso(late + 600));
});

test('NFR-16@cloud FR 1 (files, every 5 min): the cap of a run holds back only resends, never new files, and grows with the number of files so the queue is empty within a day', () => {
  const s = sandbox();
  const cap = { WS_FILES_RESEND_MIN: '1', WS_FILES_BATCH: '64' };
  keys(200).forEach((k) => s.add(k));
  ok(s.sync(T0, cap));
  assert.equal(s.puts().length, 200, 'new files are not capped');
  s.sync(T0 + 25 * DAY, cap);
  assert.equal(s.puts().length, 203, 'a 96th of the files, rounded up');
  for (let i = 1; i < 96; i++) s.sync(T0 + 25 * DAY + i * 300, cap);
  assert.equal(s.puts().length, 400);
});

test('NFR-16@cloud FR 1 (files): a batch that cannot be sent does not stop the others; it is not recorded and the run fails', () => {
  const s = sandbox();
  keys(3).forEach((k) => s.add(k));
  const r = s.sync(T0, { WS_FILES_BATCH: '1', FAKE_FAIL_MATCH: 'f000' });
  assert.notEqual(r.status, 0);
  assert.deepEqual(s.puts().map((p) => p.key), keys(3).slice(1));
  assert.deepEqual(s.state().map((l) => l[0]).sort(), keys(3).slice(1));
  assert.equal(s.stamp(), null);
});

const copy = (s, folder, key, body) => s.w(`buckets/${COPIES}/files/${folder}/${key}`, body);
const restored = (s, key) => {
  const f = path.join(s.root, 'buckets', SRC, key);
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
};

test('NFR-16@cloud FR 1 (files, restore): each wanted key gets its newest copy; a key the database no longer names is not brought back; an existing object is left alone; a key without a copy fails the run', () => {
  const s = sandbox();
  const [a, erased, kept, lost] = ['a', 'e', 'k', 'l'].map((n) => `spaces/s1/files/${n}`);
  copy(s, '20261001T000000Z-7', a, 'old');
  copy(s, '20261021T000000Z-9', a, 'new');
  copy(s, '20261001T000000Z-7', erased, 'erased on request');
  copy(s, '20261021T000000Z-9', kept, 'copy');
  s.add(kept, 'live');
  s.w('keys', `${a}\n${kept}\n${lost}\n`);
  const r = s.run('files-restore', [path.join(s.root, 'keys')], {});
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, new RegExp(`no copy: ${lost}$`, 'm'));
  assert.equal(restored(s, a), 'new');
  assert.equal(restored(s, kept), 'live');
  assert.equal(restored(s, erased), null);
});

test('NFR-16@cloud FR 1 (files, restore to a moment): with --before the newest copy sent up to that time wins; with none, the first one after it', () => {
  const s = sandbox();
  const [a, b] = ['a', 'b'].map((n) => `spaces/s1/files/${n}`);
  for (const d of ['01', '05', '20']) copy(s, `202610${d}T000000Z-1`, a, d);
  for (const d of ['20', '25']) copy(s, `202610${d}T000000Z-1`, b, d);
  s.w('keys', `${a}\n${b}\n`);
  const r = s.run('files-restore', [path.join(s.root, 'keys'), '--before', '20261010T000000Z'], {});
  ok(r);
  assert.equal(restored(s, a), '05');
  assert.equal(restored(s, b), '20');
  assert.match(r.stdout, /restored 2 file\(s\), 1 of them from a copy sent after --before/);
});

test('NFR-16@cloud FR 1 (files, restore): a keys file with anything but keys under spaces/ is refused before anything is copied', () => {
  const s = sandbox();
  copy(s, '20261001T000000Z-7', 'spaces/s1/files/a', 'x');
  for (const bad of ['spaces/../x', '/etc/passwd', 'files/20261001T000000Z-7/spaces/s1/files/a']) {
    s.w('keys', `spaces/s1/files/a\n${bad}\n`);
    const r = s.run('files-restore', [path.join(s.root, 'keys')], {});
    assert.match(r.stderr, /not a key under spaces/, bad);
    assert.equal(restored(s, 'spaces/s1/files/a'), null);
  }
});
