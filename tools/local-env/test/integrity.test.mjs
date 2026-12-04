// `pnpm local:integrity` (FIN-04@PoC FR 9; wave-4 row 17): argument handling, the database it checks, the URL kept
// out of argv and output, and the exit codes of the failure branches before the check runs (no Docker, no database).
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { DEV_DATABASE } from '../lib/backup.mjs';
import { INTEGRITY_EXIT, integrityCommand, parseIntegrityArgs } from '../lib/integrity.mjs';

const index = new URL('../index.mjs', import.meta.url).pathname;
const SECRET = 'S3cr3t-pa55word';
// The job `local-env` installs no packages: there the script cannot load `pg`, and that must be «could not run» too.
const apiHasPg = (() => {
  try {
    createRequire(new URL('../../../apps/api/package.json', import.meta.url)).resolve('pg');
    return true;
  } catch {
    return false;
  }
})();
const run = (args, env = {}) =>
  spawnSync(process.execPath, [index, 'integrity', ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: os.tmpdir(), ...env },
    input: '',
  });

test('FIN-04@PoC FR 9: local:integrity takes no arguments; anything else is refused', () => {
  assert.deepEqual(parseIntegrityArgs([]), {});
  for (const args of [['ws_dev'], ['--yes'], ['postgres://u:p@127.0.0.1/x']]) {
    const parsed = parseIntegrityArgs(args);
    assert.match(parsed.error, /usage: pnpm local:integrity/);
    assert.doesNotMatch(parsed.error, /postgres:|ws_dev/, 'an argument is never echoed back');
  }
});

test('FIN-04@PoC FR 9: local:integrity checks the pnpm local:dev database; the URL goes in the environment, never argv', () => {
  const admin = `postgres://owner:${SECRET}@127.0.0.1:5432/postgres`;
  const c = integrityCommand('/repo', admin, { PATH: '/bin' });
  assert.equal(c.cmd, process.execPath);
  assert.deepEqual(c.args, [path.join('/repo', 'apps/api/scripts/ledger-integrity.ts')]);
  assert.equal(c.cwd, path.join('/repo', 'apps/api'));
  assert.equal(new URL(c.env.DATABASE_URL).pathname, `/${DEV_DATABASE}`);
  assert.equal(new URL(c.env.DATABASE_URL).hostname, '127.0.0.1');
  assert.equal(c.env.PATH, '/bin');
  assert.ok(!c.args.join(' ').includes(SECRET), 'the password is not in argv');
});

test('FIN-04@PoC FR 9: exit codes — 0 clean, 1 violations, 2 could not run (never mistaken for violations)', () => {
  assert.deepEqual({ ...INTEGRITY_EXIT }, { clean: 0, findings: 1, notRun: 2 });
});

test('FIN-04@PoC FR 9: an argument exits 2 before anything connects', () => {
  const res = run(['extra']);
  assert.equal(res.status, INTEGRITY_EXIT.notRun);
  assert.match(res.stderr, /usage: pnpm local:integrity/);
  assert.equal(res.stdout, '');
});

test('FIN-04@PoC FR 9: a remote server in WS_TEST_PG_ADMIN_URL exits 2 and the URL is never printed', () => {
  for (const url of [`postgres://owner:${SECRET}@db.example.test:5432/postgres`, `postgres://owner:${SECRET}@127.0.0.1/postgres?host=db.example.test`]) {
    const res = run([], { WS_TEST_PG_ADMIN_URL: url });
    assert.equal(res.status, INTEGRITY_EXIT.notRun, url);
    assert.match(res.stderr, /must point at this machine/);
    for (const out of [res.stdout, res.stderr]) {
      assert.ok(!out.includes(SECRET), 'no password');
      assert.ok(!out.includes('db.example.test'), 'no host');
    }
  }
});

test('FIN-04@PoC FR 9: PGHOSTADDR in the environment is refused with exit 2', () => {
  const res = run([], { WS_TEST_PG_ADMIN_URL: `postgres://owner:${SECRET}@127.0.0.1/postgres`, PGHOSTADDR: '192.0.2.1' });
  assert.equal(res.status, INTEGRITY_EXIT.notRun);
  assert.ok(!res.stderr.includes(SECRET));
});

test('FIN-04@PoC FR 9: a local server that is not running exits 2 with a fixed message, without the URL or password', () => {
  // Port 1 on loopback: nothing listens there, so the connection is refused at once.
  const res = run([], { WS_TEST_PG_ADMIN_URL: `postgres://owner:${SECRET}@127.0.0.1:1/postgres` });
  assert.equal(res.status, INTEGRITY_EXIT.notRun, res.stderr);
  assert.match(res.stderr, apiHasPg ? /not reachable \(ECONNREFUSED\)/ : /could not load \(ERR_MODULE_NOT_FOUND\)/);
  assert.equal(res.stdout, '');
  for (const out of [res.stdout, res.stderr]) {
    assert.ok(!out.includes(SECRET), 'no password');
    assert.ok(!out.includes('owner'), 'no user');
    assert.ok(!out.includes('127.0.0.1:1'), 'no address');
  }
});
