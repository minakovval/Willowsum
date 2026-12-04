import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import {
  DEV_DATABASE,
  confirmQuestion,
  defaultBackupPath,
  dumpArgs,
  fileMessage,
  formatSize,
  isYes,
  parseBackupArgs,
  parseRestoreArgs,
  restoreArgs,
  rolesFile,
  appRolesOnly,
  roleErrors,
  dropOldSql,
  STAGING_DATABASE,
  stagingSql,
  swapSql,
  toolCommand,
} from '../lib/backup.mjs';

const index = new URL('../index.mjs', import.meta.url).pathname;
const run = (args, env = {}) =>
  spawnSync(process.execPath, [index, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: os.tmpdir(), ...env }, input: '' });
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-bk-')), 'a.dump');

test('CICD-04 local: backup and restore work on the database of `pnpm local:dev` and nothing else', () => {
  const src = fs.readFileSync(new URL('../../../apps/api/scripts/lib/local-dev.ts', import.meta.url), 'utf8');
  assert.equal(/DEV_DATABASE = "([a-z_]+)"/.exec(src)?.[1], DEV_DATABASE);
  assert.doesNotMatch(DEV_DATABASE, /^ws_t_/, 'never a test database');
});

test('CICD-04 local: the default backup file is outside the repository, named by the UTC time', () => {
  const file = defaultBackupPath(new Date('2026-11-18T07:05:09.123Z'), '/home/owner');
  assert.equal(file, '/home/owner/Willowsum-backups/ws_dev-20261118T070509Z.dump');
  assert.equal(rolesFile(file), `${file}.roles.sql`);
});

test('CICD-04 local: backup takes one optional file, restore one file and --yes; anything else is refused', () => {
  assert.deepEqual(parseBackupArgs([]), { file: undefined });
  assert.deepEqual(parseBackupArgs(['--', 'a.dump']), { file: 'a.dump' });
  assert.match(parseBackupArgs(['--yes']).error, /unknown option/);
  assert.ok(parseBackupArgs(['a', 'b']).error);
  assert.deepEqual(parseRestoreArgs(['a.dump']), { file: 'a.dump', yes: false });
  assert.deepEqual(parseRestoreArgs(['a.dump', '--yes']), { file: 'a.dump', yes: true });
  assert.deepEqual(parseRestoreArgs(['-y', 'a.dump']), { file: 'a.dump', yes: true }, '-y is the short form of --yes');
  assert.ok(parseRestoreArgs([]).error, 'the file is required');
  assert.match(parseRestoreArgs(['a.dump', '--force']).error, /unknown option/);
});

test('CICD-04 local: restore asks before it overwrites; only a clear «yes» continues', () => {
  assert.match(confirmQuestion('/x/a.dump'), /replaces the local database ws_dev/);
  assert.match(confirmQuestion('/x/a.dump'), /pnpm local:dev/);
  for (const a of ['yes', ' YES\n', 'Yes']) assert.equal(isYes(a), true, a);
  for (const a of ['', 'y', 'no', 'yes please', undefined]) assert.equal(isYes(a), false, String(a));
});

test('CICD-04 local: the path and the size are printed', () => {
  assert.equal(formatSize(512), '512 B');
  assert.equal(formatSize(2628), '2.6 KiB');
  assert.equal(formatSize(5 * 1024 * 1024), '5.0 MiB');
  assert.equal(fileMessage('Saved', '/x/a.dump', 2628), 'Saved: /x/a.dump (2.6 KiB, 2628 bytes)');
});

test('CICD-04 local: the dump is a custom-format archive and a restore stops at the first error', () => {
  assert.ok(dumpArgs().includes('-Fc'));
  assert.ok(restoreArgs().includes('--exit-on-error'));
});

test('CICD-04 local: tools run in the container of `local:up`, or the local client with the password in the environment', () => {
  const compose = { kind: 'compose', user: 'willowsum', composeArgs: (a) => ['compose', ...a] };
  const [cmd, args, env] = toolCommand(compose, 'pg_dump', 'ws_dev', ['-Fc']);
  assert.equal(cmd, 'docker');
  assert.deepEqual(args, ['compose', 'exec', '-T', 'postgres', 'pg_dump', '-U', 'willowsum', '-d', 'ws_dev', '-Fc']);
  assert.deepEqual(env, {});
  const [c2, a2, e2] = toolCommand({ kind: 'url', url: 'postgres://postgres:s3cret@127.0.0.1:5432/postgres' }, 'pg_restore', 'ws_dev', ['--list']);
  assert.equal(c2, 'pg_restore');
  assert.deepEqual(a2, ['--dbname=postgres://postgres@127.0.0.1:5432/ws_dev', '--list']);
  assert.deepEqual(e2, { PGPASSWORD: 's3cret' });
  assert.ok(!JSON.stringify(a2).includes('s3cret'), 'no password in argv');
});

test('CICD-04 local: backup and restore never reach another host', () => {
  const remote = { WS_TEST_PG_ADMIN_URL: 'postgres://postgres@db.example.com:5432/postgres' };
  const file = tmpFile();
  fs.writeFileSync(file, 'x');
  const out = tmpFile();
  for (const args of [['backup', out], ['restore', file, '--yes']]) {
    const res = run(args, remote);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /must point at this machine/);
  }
  assert.equal(fs.existsSync(out), false);
});

test('CICD-04 local: restore of a missing file or without a file stops before anything is touched', () => {
  assert.match(run(['restore']).stderr, /usage: pnpm local:restore/);
  assert.match(run(['restore', '/nonexistent/a.dump', '--yes']).stderr, /No such file/);
});

test('CICD-04 local: backup never overwrites an existing file', () => {
  const file = tmpFile();
  fs.writeFileSync(file, 'keep');
  const res = run(['backup', file]);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /never overwritten/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'keep');
});

// Reviewer patch (PR #520): stub PostgreSQL clients on PATH log each call and its stdin, so the order of restore steps
// is checked without a server. `pg_restore --list` fails when FAIL_LIST is set.
const stubs = (extra = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-bk-bin-'));
  const log = path.join(dir, 'calls.log');
  const body = { psql: `cat >> "${log}"; echo 1`, pg_dump: 'printf PGDMP', pg_dumpall: 'echo "CREATE ROLE r;"', pg_restore: 'case "$*" in *--list*) [ -z "$FAIL_LIST" ] ;; esac' };
  for (const [name, cmd] of Object.entries(body)) fs.writeFileSync(path.join(dir, name), `#!/bin/sh\necho "${name} $*" >> "${log}"\n${cmd}\n`, { mode: 0o755 });
  const env = { PATH: `${dir}:${process.env.PATH}`, WS_TEST_PG_ADMIN_URL: 'postgres://postgres@127.0.0.1:1/postgres', ...extra };
  return { env, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '') };
};

test('CICD-04 local: restore without --yes and without a terminal stops before the database is dropped', () => {
  const file = tmpFile();
  fs.writeFileSync(file, 'PGDMP');
  const s = stubs();
  const res = run(['restore', file], s.env);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /add --yes/);
  assert.doesNotMatch(s.calls(), /DROP DATABASE/);
  const yes = stubs();
  assert.equal(run(['restore', file, '--yes'], yes.env).status, 0, 'the stubs reach the drop with --yes');
  assert.match(yes.calls(), /CREATE DATABASE ws_dev_restore;[\s\S]*pg_restore .*ws_dev_restore[\s\S]*RENAME TO ws_dev_old;[\s\S]*DROP DATABASE IF EXISTS ws_dev_old;/);
});

test('CICD-04 local: restore of a file that is not a backup stops before the database is dropped', () => {
  const file = tmpFile();
  fs.writeFileSync(file, 'not a dump');
  const s = stubs({ FAIL_LIST: '1' });
  const res = run(['restore', file, '--yes'], s.env);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /not a readable PostgreSQL backup/);
  assert.doesNotMatch(s.calls(), /DROP DATABASE/);
});

test('CICD-04 local: the backup and its roles file are readable by the owner only', () => {
  const out = tmpFile();
  const res = run(['backup', out], stubs().env);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(fs.statSync(out).mode & 0o777, 0o600);
  assert.equal(fs.statSync(rolesFile(out)).mode & 0o777, 0o600);
});

test('CICD-04 local: a failed dump or restore never looks like a success; no password in argv, output or roles; a new folder is 0700', () => {
  const failing = (tool, body) => ((s) => (fs.writeFileSync(path.join(s.env.PATH.split(':')[0], tool), `#!/bin/sh\n${body}\n`), s))(stubs());
  const s = stubs({ WS_TEST_PG_ADMIN_URL: 'postgres://postgres:s3cret@127.0.0.1:1/postgres' });
  const out = path.join(path.dirname(tmpFile()), 'new', 'a.dump');
  const res = run(['backup', out], s.env);
  assert.equal(fs.statSync(path.dirname(out)).mode & 0o777, 0o700);
  assert.deepEqual(fs.readdirSync(path.dirname(out)).sort(), ['a.dump', 'a.dump.roles.sql'], 'no temporary file is left');
  assert.match(s.calls(), /^pg_dumpall .*--no-role-passwords/m);
  assert.doesNotMatch(s.calls() + res.stdout + res.stderr, /s3cret/);
  const bad = tmpFile();
  assert.equal(run(['backup', bad], failing('pg_dump', 'exit 3').env).status, 1);
  assert.deepEqual(fs.readdirSync(path.dirname(bad)), [], 'a failed dump leaves no file that looks like a backup');
  fs.writeFileSync(bad, 'PGDMP');
  const broken = run(['restore', bad, '--yes'], failing('pg_restore', 'case "$*" in *--list*) ;; *) exit 3 ;; esac').env);
  assert.equal(broken.status, 1);
  assert.doesNotMatch(broken.stdout, /Restored/);
});

// Fix round 1 (PR #520): B1 and B2 tests from the security review, then the roles replay and the roles file.
test('CICD-04 local: a restore goes into a staging database; ws_dev is replaced only after pg_restore succeeded', () => {
  assert.equal(STAGING_DATABASE, 'ws_dev_restore');
  assert.equal(stagingSql(), 'DROP DATABASE IF EXISTS ws_dev_restore;\nCREATE DATABASE ws_dev_restore;\n');
  assert.doesNotMatch(swapSql(), /FORCE/, 'a running `pnpm local:dev` makes the restore stop instead of being cut off');
  const file = tmpFile();
  fs.writeFileSync(file, 'PGDMP');
  const s = stubs();
  fs.writeFileSync(path.join(s.env.PATH.split(':')[0], 'pg_restore'), '#!/bin/sh\necho "pg_restore $*" >> "$(dirname "$0")/calls.log"\ncase "$*" in *--list*) ;; *) exit 3 ;; esac\n');
  const res = run(['restore', file, '--yes'], s.env);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /ws_dev is unchanged/);
  assert.match(s.calls(), /^pg_restore --dbname=\S+\/ws_dev_restore /m, 'the restore never writes into ws_dev');
  assert.doesNotMatch(s.calls(), /DROP DATABASE IF EXISTS ws_dev;|RENAME TO ws_dev_old/, 'ws_dev is not touched when the restore failed');
  assert.match(s.calls(), /DROP DATABASE IF EXISTS ws_dev_restore;\n$/, 'the staging database is dropped afterwards');
});

test('CICD-04 local: a `dbname` parameter in WS_TEST_PG_ADMIN_URL cannot send a tool to another database', () => {
  const [, args] = toolCommand({ kind: 'url', url: 'postgres://postgres@127.0.0.1:5432/postgres?dbname=ws_t_other&sslmode=disable' }, 'pg_restore', 'ws_dev', []);
  assert.deepEqual(args, ['--dbname=postgres://postgres@127.0.0.1:5432/ws_dev?sslmode=disable']);
});

test('CICD-04 local: roles that could not be replayed are reported; a failed replay stops with ws_dev unchanged', () => {
  const file = tmpFile();
  fs.writeFileSync(file, 'PGDMP');
  fs.writeFileSync(rolesFile(file), 'CREATE ROLE ws_a;\nALTER ROLE ws_r WITH LOGIN;\n');
  const replay = (status) => {
    const s = stubs();
    const psql = `#!/bin/sh\necho "psql $*" >> "$(dirname "$0")/calls.log"\nin=$(cat); echo "$in" >> "$(dirname "$0")/calls.log"\ncase "$in" in *"CREATE ROLE"*) echo 'ERROR:  role "postgres" already exists' >&2; echo 'ERROR:  role "r" does not exist' >&2; exit ${status} ;; esac\necho 1\n`;
    fs.writeFileSync(path.join(s.env.PATH.split(':')[0], 'psql'), psql);
    return { s, res: run(['restore', file, '--yes'], s.env) };
  };
  const warned = replay(0);
  assert.equal(warned.res.status, 0, warned.res.stderr);
  assert.match(warned.res.stderr, /not applied[\s\S]*role "r" does not exist/);
  assert.doesNotMatch(warned.res.stderr, /already exists/, '«already exists» is expected and not reported');
  const failed = replay(2);
  assert.equal(failed.res.status, 1);
  assert.match(failed.res.stderr, /roles[\s\S]*ws_dev is unchanged/);
  assert.doesNotMatch(failed.s.calls(), /pg_restore --dbname=\S+\/ws_dev_restore /, 'no restore after a failed replay');
  assert.doesNotMatch(failed.s.calls(), /DROP DATABASE IF EXISTS ws_dev;|RENAME TO ws_dev_old/);
  assert.match(failed.s.calls(), /DROP DATABASE IF EXISTS ws_dev_restore;\n$/);
});

test('CICD-04 local: backup never writes the roles file through a link left at its path', () => {
  const out = tmpFile();
  const target = path.join(path.dirname(out), 'elsewhere.sql');
  fs.symlinkSync(target, rolesFile(out));
  const res = run(['backup', out], stubs().env);
  assert.equal(res.status, 1);
  assert.equal(fs.existsSync(target), false, 'the link target is not created');
  assert.equal(fs.existsSync(out), false, 'no backup without its roles file');
  assert.deepEqual(fs.readdirSync(path.dirname(out)), ['a.dump.roles.sql'], 'no temporary file is left');
});

// Follow-up of PR #520 (issue #566). Stub psql: `exists-<name>` files say which databases exist; stdin is logged;
// a statement text in FAIL_ON makes that psql call exit 3.
const swapStubs = (existing, failOn) => {
  const s = stubs();
  const dir = s.env.PATH.split(':')[0];
  for (const n of existing) fs.writeFileSync(path.join(dir, `exists-${n}`), '');
  const psql = `#!/bin/sh\necho "psql $*" >> "${dir}/calls.log"\ncase "$*" in *pg_database*) n=$(echo "$*" | sed "s/.*datname = '\\([a-z_]*\\)'.*/\\1/"); [ -e "${dir}/exists-$n" ] && echo 1; exit 0 ;; esac\nin=$(cat); echo "$in" >> "${dir}/calls.log"\ncase "$in" in *"${failOn}"*) echo 'ERROR:  busy' >&2; exit 3 ;; esac\n`;
  fs.writeFileSync(path.join(dir, 'psql'), psql, { mode: 0o755 });
  const file = tmpFile();
  fs.writeFileSync(file, 'PGDMP');
  const res = run(['restore', file, '--yes'], s.env);
  return { res, calls: s.calls() };
};

test('CICD-04 local: the swap renames ws_dev aside first and drops the old copy last; ws_dev is never dropped before the new one is in place', () => {
  assert.equal(
    swapSql(true),
    'DROP DATABASE IF EXISTS ws_dev_old;\nALTER DATABASE ws_dev RENAME TO ws_dev_old;\nALTER DATABASE ws_dev_restore RENAME TO ws_dev;\n',
  );
  assert.equal(swapSql(false), 'DROP DATABASE IF EXISTS ws_dev_old;\nALTER DATABASE ws_dev_restore RENAME TO ws_dev;\n');
  assert.equal(dropOldSql(), 'DROP DATABASE IF EXISTS ws_dev_old;\n');
  assert.doesNotMatch(swapSql(true), /DROP DATABASE IF EXISTS ws_dev;/);
  const ok = swapStubs(['ws_dev'], 'NEVER');
  assert.equal(ok.res.status, 0, ok.res.stderr);
  assert.match(ok.calls, /RENAME TO ws_dev_old;\nALTER DATABASE ws_dev_restore RENAME TO ws_dev;\n[\s\S]*DROP DATABASE IF EXISTS ws_dev_old;\n$/, 'the old copy is dropped last');
});

test('CICD-04 local: a failed staging step or swap is never a success; the restored copy stays when ws_dev is gone (survivors of #520)', () => {
  const staging = swapStubs(['ws_dev'], 'CREATE DATABASE');
  assert.equal(staging.res.status, 1, 'staging status is not ignored');
  assert.doesNotMatch(staging.res.stdout, /Restored/);
  assert.match(staging.res.stderr, /ws_dev is unchanged/);
  assert.doesNotMatch(staging.calls, /pg_restore --dbname=\S+\/ws_dev_restore |RENAME/);
  const kept = swapStubs(['ws_dev'], 'RENAME');
  assert.equal(kept.res.status, 1, 'swap status is not ignored');
  assert.doesNotMatch(kept.res.stdout, /Restored/);
  assert.match(kept.res.stderr, /ws_dev is unchanged/);
  assert.match(kept.calls, /DROP DATABASE IF EXISTS ws_dev_restore;\n$/, 'the staging database is dropped afterwards');
  const gone = swapStubs([], 'RENAME');
  assert.equal(gone.res.status, 1);
  assert.match(gone.res.stderr, /restored copy is in ws_dev_restore/);
  assert.doesNotMatch(gone.calls, /RENAME[\s\S]*DROP DATABASE IF EXISTS ws_dev_restore;/, 'the only copy is not dropped');
});

test('CICD-04 local: a rerun after a crash between the renames puts ws_dev_old back first', () => {
  const r = swapStubs(['ws_dev_old'], 'NEVER');
  assert.match(r.calls, /ALTER DATABASE ws_dev_old RENAME TO ws_dev;\n[\s\S]*CREATE DATABASE ws_dev_restore;/);
});

test('CICD-04 local: a password= URL parameter goes through PGPASSWORD, not argv', () => {
  const [, args, env] = toolCommand({ kind: 'url', url: 'postgres://postgres@127.0.0.1:5432/postgres?password=s3cret&sslmode=disable' }, 'psql', 'ws_dev', []);
  assert.deepEqual(args, ['--dbname=postgres://postgres@127.0.0.1:5432/ws_dev?sslmode=disable']);
  assert.deepEqual(env, { PGPASSWORD: 's3cret' });
});

test('CICD-04 local: the roles warning works for the Ukrainian psql too, and «already exists» stays quiet in both', () => {
  const uk = 'psql:r.sql:3: ПОМИЛКА:  роль "r" не існує\nПОМИЛКА:  роль "postgres" вже існує\nERROR:  role "x" already exists';
  assert.deepEqual(roleErrors(uk), ['psql:r.sql:3: ПОМИЛКА:  роль "r" не існує']);
  assert.deepEqual(roleErrors('ERROR:  boom'), ['ERROR:  boom']);
});

test('CICD-04 local: the roles file keeps the application roles only', () => {
  const dump = [
    '--', 'SET default_transaction_read_only = off;',
    'CREATE ROLE postgres;', 'ALTER ROLE postgres WITH SUPERUSER LOGIN;',
    'CREATE ROLE ws_mod_budget;', 'ALTER ROLE ws_mod_budget WITH NOLOGIN NOINHERIT;',
    'CREATE ROLE other_app;', 'GRANT ws_own_budget TO ws_mod_budget GRANTED BY postgres;', 'GRANT pg_monitor TO other_app;',
  ].join('\n');
  const out = appRolesOnly(dump);
  assert.match(out, /CREATE ROLE ws_mod_budget;/);
  assert.match(out, /ALTER ROLE ws_mod_budget /);
  assert.match(out, /GRANT ws_own_budget TO ws_mod_budget/);
  assert.doesNotMatch(out, /CREATE ROLE postgres|SUPERUSER|other_app|pg_monitor/);
  const file = tmpFile();
  const s = stubs();
  fs.writeFileSync(path.join(s.env.PATH.split(':')[0], 'pg_dumpall'), `#!/bin/sh\ncat <<'EOF'\n${dump}\nEOF\n`, { mode: 0o755 });
  assert.equal(run(['backup', file], s.env).status, 0);
  assert.doesNotMatch(fs.readFileSync(rolesFile(file), 'utf8'), /SUPERUSER|other_app/);
});

// Security review of PR #1056: the roles file runs as superuser, so every kept line is one whole statement of the
// shape pg_dumpall writes for an application role, and nothing more.
test('CICD-04 local: a roles line keeps one whole statement and never raises a role above the application rights', () => {
  const genuine = [
    'SET default_transaction_read_only = off;',
    "SET client_encoding = 'UTF8';",
    'SET standard_conforming_strings = on;',
    'CREATE ROLE ws_mod_budget;',
    'ALTER ROLE ws_mod_budget WITH NOSUPERUSER NOINHERIT NOCREATEROLE NOCREATEDB NOLOGIN NOREPLICATION NOBYPASSRLS;',
    "ALTER ROLE ws_er_budget WITH NOSUPERUSER NOINHERIT NOCREATEROLE NOCREATEDB NOLOGIN NOREPLICATION NOBYPASSRLS VALID UNTIL '-infinity';",
    'GRANT ws_own_budget TO ws_mod_budget WITH INHERIT FALSE, SET TRUE GRANTED BY postgres;',
  ];
  assert.equal(appRolesOnly(genuine.join('\n')), genuine.join('\n'), 'what pg_dumpall writes for ws_ roles is kept as it is');
  const crafted = [
    'CREATE ROLE ws_a; CREATE ROLE other_x;',
    'CREATE ROLE ws_a SUPERUSER;',
    'CREATE ROLE "ws_a;',
    'ALTER ROLE ws_a WITH SUPERUSER;',
    'ALTER ROLE ws_a WITH NOSUPERUSER BYPASSRLS;',
    'ALTER ROLE ws_a WITH CREATEROLE;',
    'ALTER ROLE ws_a WITH NOLOGIN; SELECT 1;',
    'GRANT ws_a TO other_x;',
    "ALTER ROLE ws_a SET search_path = 'x';",
    'GRANT ws_a TO ws_b ,other_x;',
    'GRANT ws_a TO ws_b; SELECT 1;',
    'GRANT ws_a TO ws_b \\echo x',
    'SET client_encoding = 1; SELECT 1;',
    'SET role ws_a;',
    '-- x \\echo x',
  ];
  for (const line of crafted) assert.equal(appRolesOnly(line), '', line);
});

test('CICD-04 local: the roles file of an old backup is filtered at replay too', () => {
  const file = tmpFile();
  fs.writeFileSync(file, 'PGDMP');
  fs.writeFileSync(rolesFile(file), 'CREATE ROLE other_app;\nCREATE ROLE ws_a;\n');
  const s = stubs();
  assert.equal(run(['restore', file, '--yes'], s.env).status, 0);
  assert.match(s.calls(), /CREATE ROLE ws_a;/);
  assert.doesNotMatch(s.calls(), /other_app/);
});

test('CICD-04 local: a failed second rename puts the previous ws_dev back and keeps it', () => {
  const s = stubs();
  const dir = s.env.PATH.split(':')[0];
  fs.writeFileSync(path.join(dir, 'exists-ws_dev'), '');
  const psql = [
    '#!/bin/sh',
    `d="${dir}"`,
    'echo "psql $*" >> "$d/calls.log"',
    `case "$*" in *pg_database*) n=$(echo "$*" | sed "s/.*datname = '\\([a-z_]*\\)'.*/\\1/"); [ -e "$d/exists-$n" ] && echo 1; exit 0 ;; esac`,
    'in=$(cat); echo "$in" >> "$d/calls.log"',
    'case "$in" in',
    '  *"ws_dev_old RENAME TO ws_dev;"*) mv "$d/exists-ws_dev_old" "$d/exists-ws_dev" ;;',
    '  *"ws_dev RENAME TO ws_dev_old;"*) mv "$d/exists-ws_dev" "$d/exists-ws_dev_old"; echo "ERROR:  busy" >&2; exit 3 ;;',
    'esac',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'psql'), psql, { mode: 0o755 });
  const file = tmpFile();
  fs.writeFileSync(file, 'PGDMP');
  const res = run(['restore', file, '--yes'], s.env);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /ws_dev is unchanged/);
  assert.match(s.calls(), /RENAME TO ws_dev_old;[\s\S]*ALTER DATABASE ws_dev_old RENAME TO ws_dev;\n/, 'the previous ws_dev is put back');
  assert.ok(fs.existsSync(path.join(dir, 'exists-ws_dev')));
});

test('CICD-04 local: a restore without any ws_dev (deleted volume) only renames the restored copy in', () => {
  const s = stubs();
  const dir = s.env.PATH.split(':')[0];
  const psql = `#!/bin/sh\necho "psql $*" >> "${dir}/calls.log"\ncase "$*" in *pg_database*) exit 0 ;; esac\ncat >> "${dir}/calls.log"\n`;
  fs.writeFileSync(path.join(dir, 'psql'), psql, { mode: 0o755 });
  const file = tmpFile();
  fs.writeFileSync(file, 'PGDMP');
  const res = run(['restore', file, '--yes'], s.env);
  assert.equal(res.status, 0, res.stderr);
  assert.doesNotMatch(s.calls(), /ALTER DATABASE ws_dev RENAME/);
  assert.match(s.calls(), /ALTER DATABASE ws_dev_restore RENAME TO ws_dev;/);
});

test('CICD-04 local: a swap that fails after ws_dev was renamed aside puts ws_dev_old back', () => {
  const s = stubs();
  const dir = s.env.PATH.split(':')[0];
  fs.writeFileSync(path.join(dir, 'exists-ws_dev'), '');
  // Stateful stub: the first rename moves ws_dev aside, the second one fails, the undo moves it back.
  const psql = `#!/bin/sh\necho "psql $*" >> "${dir}/calls.log"\ncase "$*" in *pg_database*) n=$(echo "$*" | sed "s/.*datname = '\\([a-z_]*\\)'.*/\\1/"); [ -e "${dir}/exists-$n" ] && echo 1; exit 0 ;; esac\nin=$(cat); echo "$in" >> "${dir}/calls.log"\ncase "$in" in *"ws_dev_restore RENAME"*) case "$in" in *"ws_dev RENAME TO ws_dev_old"*) mv "${dir}/exists-ws_dev" "${dir}/exists-ws_dev_old" ;; esac; echo 'ERROR:  busy' >&2; exit 3 ;; *"ws_dev_old RENAME TO ws_dev"*) mv "${dir}/exists-ws_dev_old" "${dir}/exists-ws_dev" ;; esac\n`;
  fs.writeFileSync(path.join(dir, 'psql'), psql, { mode: 0o755 });
  const file = tmpFile();
  fs.writeFileSync(file, 'PGDMP');
  const res = run(['restore', file, '--yes'], s.env);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /ws_dev is unchanged/);
  assert.match(s.calls(), /ws_dev_restore RENAME TO ws_dev;\n[\s\S]*ALTER DATABASE ws_dev_old RENAME TO ws_dev;\n[\s\S]*DROP DATABASE IF EXISTS ws_dev_restore;\n$/);
  assert.equal(fs.existsSync(path.join(dir, 'exists-ws_dev')), true, 'ws_dev is back');
});

// Confirmation round of PR #1056: psql ends a `--` comment at a bare CR, so a comment line must not carry one; and
// the end anchors, the member of a grant and the CRLF handling each need a test that fails without them.
test('CICD-04 local: a roles comment never hides a statement after a bare CR, and a CRLF file is kept', () => {
  for (const line of [
    '-- x\rCREATE ROLE other_x;',
    '-- x\r\rCREATE ROLE other_x;',
    'SET standard_conforming_strings = on; SELECT 1;',
    'GRANT pg_read_server_files TO ws_a;',
    'GRANT other_x TO ws_a;',
    "SET client_encoding = 'SJIS';",
  ])
    assert.equal(appRolesOnly(line), '', JSON.stringify(line));
  const crlf = '--\r\n-- Roles\r\n--\r\n\r\nCREATE ROLE ws_a;\r\nALTER ROLE ws_a WITH NOSUPERUSER INHERIT NOLOGIN;\r\n';
  assert.equal(appRolesOnly(crlf), crlf.replace(/\r/g, ''), 'a CRLF roles file keeps its ws_ lines');
});
