// `pnpm evaluator` end to end: needs the PostgreSQL of `pnpm local:dev` (Docker, or WS_TEST_PG_ADMIN_URL); no browser
// (the fixture scenarios use Playwright's request context). Run: `node --test tools/evaluator/test/run.it.mjs`.
// The runner starts the app the way `pnpm local:dev` does on the given web port, on a throwaway database, with the
// synthetic statements, runs the fixture scenarios (one passes, one fails on purpose), then drops the database.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

it('runs the scenarios against pnpm local:dev on the slot port, exit 1 on a failing one, and drops its database', { timeout: 600_000 }, async () => {
  const port = String(await freePort());
  const child = spawn(process.execPath, [path.join(repoRoot, 'tools/evaluator/index.mjs')], {
    cwd: repoRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, WS_EVALUATOR_DIR: path.join(here, 'fixtures/stack/evaluator'), WS_EVALUATOR_WEB_PORT: port },
  });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const code = await new Promise((resolve) => child.on('exit', resolve));

  assert.equal(code, 1, out);
  assert.match(out, new RegExp(`Starting the app \\(pnpm local:dev\\) on port ${port}, database (ws_t_evaluator_[0-9a-f]{8})`));
  assert.match(out, new RegExp(`The app is running at http://[^\\s]+:${port}\\.`));
  assert.match(out, /1 failed[\s\S]*fixture: a failing scenario/);
  assert.match(out, /1 passed/);
  const database = /database (ws_t_evaluator_[0-9a-f]{8})/.exec(out)[1];
  assert.match(out, new RegExp(`Database ${database} dropped\\.`));
  const list = spawnSync(process.execPath, [path.join(repoRoot, 'tools/local-env/index.mjs'), 'db-test', 'list'], { encoding: 'utf8' });
  assert.equal(list.status, 0, list.stderr);
  assert.doesNotMatch(list.stdout, new RegExp(database));
});
