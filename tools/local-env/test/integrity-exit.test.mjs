// `pnpm local:integrity` (FIN-04@PoC FR 9): the exit code fails closed when the check process dies or local-env
// itself throws — «could not run» (2), never «clean» (0) or «violations» (1). Preloads in fixtures/ stand in for the
// failure; no Docker, no database.
import assert from 'node:assert/strict';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { INTEGRITY_EXIT, integrityExit } from '../lib/integrity.mjs';

const index = new URL('../index.mjs', import.meta.url).pathname;
const fixture = (name) => new URL(`./fixtures/${name}`, import.meta.url).pathname;
const SECRET = ['not', 'a', 'real', 'pw'].join('-');
const run = (preload) =>
  spawnSync(process.execPath, [index, 'integrity'], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      HOME: os.tmpdir(),
      WS_TEST_PG_ADMIN_URL: `postgres://owner:${SECRET}@127.0.0.1:1/postgres`,
      NODE_OPTIONS: `--require=${fixture(preload)}`,
    },
    input: '',
  });

test('FIN-04@PoC FR 9: the check process killed by a signal exits 2, not 0', () => {
  const res = run('integrity-killed.cjs');
  assert.equal(res.status, INTEGRITY_EXIT.notRun, res.stderr);
  assert.equal(res.stdout, '');
});

test('FIN-04@PoC FR 9: an unexpected error inside local:integrity exits 2, not 1, and prints no password', () => {
  const res = run('integrity-throws.cjs');
  assert.equal(res.status, INTEGRITY_EXIT.notRun, res.stderr);
  assert.ok(!res.stderr.includes(SECRET) && !res.stdout.includes(SECRET), 'no password');
});

test('FIN-04@PoC FR 9: the check process crashing before its report (Node exits 1) exits 2, not «violations»', () => {
  const res = run('integrity-crashes.cjs');
  assert.equal(res.status, INTEGRITY_EXIT.notRun, res.stderr);
  assert.equal(res.stdout, '');
});

test('FIN-04@PoC FR 9: 0 and 1 count only with the report that ends with their line; anything else is 2', () => {
  const clean = 'Ledger integrity check: 1 space(s).\nNo violations.\n';
  const found = 'Ledger integrity check: 1 space(s).\nViolations found. Nothing was changed; agents see only these counts.\n';
  assert.equal(integrityExit({ status: 0, stdout: clean }), INTEGRITY_EXIT.clean);
  assert.equal(integrityExit({ status: 1, stdout: found }), INTEGRITY_EXIT.findings);
  for (const res of [
    { status: 1, stdout: '' },
    { status: 1, stdout: clean },
    { status: 0, stdout: found },
    { status: 0, stdout: '' },
    { status: null, stdout: clean },
    { status: 2, stdout: '' },
    { status: 7, stdout: found },
  ])
    assert.equal(integrityExit(res), INTEGRITY_EXIT.notRun, JSON.stringify(res));
});
