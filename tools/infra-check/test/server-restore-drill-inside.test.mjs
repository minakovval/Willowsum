// Release cloud C7 (CICD-07@cloud FR 3; NFR-16@cloud FR 6; issue #2152): restore-drill-inside, the script of the drill's
// throwaway container, run against a temporary folder in place of /drill with fake postgres, pgbackrest, pg_controldata,
// pg_ctl and psql. The fakes refuse what the real programs refused in a live run: pgBackRest a --target-action without a
// --type, PostgreSQL a data folder without its configuration files or with less than the primary's recovery parameters.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';

const SCRIPT = fs.readFileSync(path.join(REPO_ROOT, 'infra/server/backup/restore-drill-inside'), 'utf8');
const AUTO = "restore_command = 'pgbackrest archive-get %f \"%p\"'\n";

const FAKES = {
  postgres: 'echo "postgres (PostgreSQL) 16.11"',
  pgbackrest: `case "$*" in
  version) echo "pgBackRest 2.50" ;;
  *) case "$*" in *--target-action*) case "$*" in *--type=*) ;; *) echo "option 'target-action' not valid without option 'type'" >&2; exit 31 ;; esac ;; esac
     printf '%s' "$FAKE_AUTO" >"$DRILL/pgdata/postgresql.auto.conf"; : >"$DRILL/pgdata/recovery.signal" ;;
esac`,
  pg_controldata: `[ "\${FAKE_NO_CONTROL:-0}" = 1 ] && exit 0
printf 'max_connections setting:              130\\nmax_worker_processes setting:         9\\nmax_wal_senders setting:              11\\nmax_prepared_xacts setting:           2\\nmax_locks_per_xact setting:           96\\n'`,
  pg_ctl: `case "$*" in *" start")
  for f in postgresql.conf pg_hba.conf pg_ident.conf; do [ -f "$DRILL/pgdata/$f" ] || { echo "could not access the server configuration file $f" >&2; exit 1; }; done
  echo "$*" >"$DRILL/started" ;;
esac`,
  psql: `case "$*" in
  *pg_is_in_recovery*) n=$(cat "$DRILL/polls" 2>/dev/null || echo 0); echo $((n + 1)) >"$DRILL/polls"
    if [ "$n" -lt 2 ]; then echo "\${FAKE_REPLAY_STATE:-not paused}"; else echo done; fi ;;
  *pg_last_wal_replay_lsn*) echo "\${FAKE_REPLAYED:-0000000000000006}" ;;
  *) [ "$(cat "$DRILL/polls" 2>/dev/null || echo 0)" -ge 3 ] || echo "$*" >>"$DRILL/early"; echo 7 ;;
esac`,
  sleep: ':',
};

function drill(env = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'c7i-'));
  const dir = path.join(root, 'drill');
  for (const d of ['bin', 'drill/pgdata', 'drill/sock', 'drill/conf']) fs.mkdirSync(path.join(root, d), { recursive: true });
  for (const [name, body] of Object.entries(FAKES)) fs.writeFileSync(path.join(root, 'bin', name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(root, 'inside.sh'), SCRIPT.replaceAll('/drill', dir));
  const wal = path.join(dir, 'repo/archive/willowsum/16-1/0000000100000000');
  fs.mkdirSync(wal, { recursive: true });
  for (const n of [3, 4, 6]) fs.writeFileSync(path.join(wal, `00000001000000000000000${n}-${'a'.repeat(40)}.zst`), '');
  const r = spawnSync('bash', [path.join(root, 'inside.sh')], {
    encoding: 'utf8',
    timeout: 30_000,
    env: { PATH: `${path.join(root, 'bin')}:${process.env.PATH}`, DRILL: dir, FAKE_AUTO: AUTO, ...env },
  });
  const read = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : null);
  return { r, dir, read };
}

test('CICD-07@cloud FR 3: the drill restores to the end of the archive with options pgBackRest accepts and starts PostgreSQL on the copy', () => {
  const { r, read } = drill();
  assert.equal(r.status, 0, r.stderr);
  assert.match(read('result.env'), /^entries=7$/m);
});

test('NFR-16@cloud FR 6: the copy has no configuration files, so the drill writes them: socket only, the local postgres user only, no archiving', () => {
  const { r, dir, read } = drill();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(read('pgdata/pg_hba.conf'), 'local all postgres peer\n');
  assert.equal(read('pgdata/pg_ident.conf'), '');
  assert.doesNotMatch(read('pgdata/postgresql.conf'), /archive|listen|restore_command|recovery/);
  const start = read('started');
  assert.match(start, /-c listen_addresses= -c unix_socket_directories=\S+ -c archive_mode=off -c archive_command=\/bin\/true/);
  assert.ok(start.includes(`unix_socket_directories=${dir}/sock`));
});

test('NFR-16@cloud FR 6: the recovery parameters are those of the primary, from the control file of the copy; none there, no start', () => {
  assert.equal(
    drill().read('pgdata/postgresql.conf'),
    'max_connections = 130\nmax_worker_processes = 9\nmax_wal_senders = 11\nmax_prepared_transactions = 2\nmax_locks_per_transaction = 96\n',
  );
  const none = drill({ FAKE_NO_CONTROL: '1' });
  assert.equal(none.r.status, 1);
  assert.match(none.r.stderr, /control file has no max_connections/);
  assert.equal(none.read('started'), null);
});

test('CICD-07@cloud FR 3: the recovery settings pgBackRest wrote are left as they are', () => {
  const { read } = drill();
  assert.equal(read('pgdata/postgresql.auto.conf'), AUTO);
  assert.equal(read('pgdata/recovery.signal'), '');
});

test('NFR-16@cloud FR 8: the ledger is checked only after the replay has ended; a paused replay fails the drill', () => {
  const good = drill();
  assert.equal(good.r.status, 0, good.r.stderr);
  assert.equal(good.read('early'), null, 'a check ran during the replay');
  const paused = drill({ FAKE_REPLAY_STATE: 'paused' });
  assert.equal(paused.r.status, 1);
  assert.match(paused.r.stderr, /the replay is paused/);
  assert.equal(paused.read('result.env'), null);
});

test('CICD-07@cloud FR 3: a replay that stopped before the newest segment of the copy (a missing or damaged one) fails the drill', () => {
  const { r, read } = drill({ FAKE_REPLAYED: '0000000000000004' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /the replay stopped at 0000000000000004, the newest segment of the copy is 0000000000000006/);
  assert.equal(read('result.env'), null);
});
