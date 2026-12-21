// CICD-02 (2026-12-21, .claude/references/ci-minutes.md): several test runs share one CI runner. These
// tests fail if a failed, killed or lost run could pass: tools/ci-gates/parallel.mjs, integration-shards.mjs and the
// e2e lanes of apps/web/e2e/run.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plan, testIds } from '../../../apps/web/e2e/run.mjs';
import { shardTasks } from '../../ci-gates/integration-shards.mjs';
import { runParallel } from '../../ci-gates/parallel.mjs';
import { E2E_HARNESS, e2eMainNeeded } from '../lib/ci-paths.mjs';

const node = (name, code, env) => ({ name, command: process.execPath, args: ['-e', code], env });
async function run(tasks) {
  let out = '';
  const ok = await runParallel(tasks, (t) => (out += t));
  return { ok, out };
}

test('parallel: passes only when every task passed, and marks each line with its task', async () => {
  const { ok, out } = await run([
    node('a', 'console.log("one\\ntwo")'),
    node('b', 'process.stderr.write(process.env.X)', { X: 'no newline' }),
  ]);
  assert.equal(ok, true);
  for (const l of ['[a] one\n', '[a] two\n', '[b] no newline\n', 'passed: a (exit 0,', 'passed: b (exit 0,']) assert.ok(out.includes(l), l);
});

test('parallel: one failed task fails the run, and the others still run to their end', async () => {
  const { ok, out } = await run([node('bad', 'process.exit(3)'), node('slow', 'setTimeout(() => console.log("done"), 300)')]);
  assert.equal(ok, false);
  assert.match(out, /\[slow\] done\n/);
  assert.match(out, /FAILED: bad \(exit 3,/);
  assert.match(out, /::error::failed: bad\n/);
});

test('parallel: a killed task, a command that does not exist and an empty list fail', async () => {
  const killed = await run([node('k', 'process.kill(process.pid, "SIGKILL")')]);
  assert.equal(killed.ok, false);
  assert.match(killed.out, /FAILED: k \(signal SIGKILL,/);
  assert.equal((await run([{ name: 'x', command: '/no/such/command', args: [] }])).ok, false);
  assert.equal((await run([])).ok, false);
});

test('parallel: a GitHub annotation keeps its form, so it still shows on the PR', async () => {
  const { out } = await run([node('a', 'console.log("::error::x")')]);
  assert.match(out, /^::error::x$/m);
});

const url = (port, db = 'postgres') => `postgres://u:p@localhost:${port}/${db}`;

test('integration shards: each shard runs the suite with its own shard and its own server', () => {
  const tasks = shardTasks({ WS_SHARDS: '1/6 2/6', WS_SHARD_DATABASE_URLS: `${url(5432)}\n ${url(5433)}` });
  assert.deepEqual(
    tasks.map((t) => [t.command, t.args, t.env]),
    [
      ['pnpm', ['--filter', '@willowsum/api', 'test:integration', '--shard=1/6'], { DATABASE_URL: url(5432) }],
      ['pnpm', ['--filter', '@willowsum/api', 'test:integration', '--shard=2/6'], { DATABASE_URL: url(5433) }],
    ],
  );
});

test('integration shards: a missing, malformed or repeated shard and a missing or shared server are refused', () => {
  const refused = (WS_SHARDS, urls, why) => assert.throws(() => shardTasks({ WS_SHARDS, WS_SHARD_DATABASE_URLS: urls }), why);
  refused(undefined, '', /WS_SHARDS is empty/);
  refused('1/6 x', `${url(1)} ${url(2)}`, /not a shard: x/);
  refused('1/6 1/6', `${url(1)} ${url(2)}`, /listed twice/);
  refused('1/6 2/6', url(1), /need 2 database URLs, got 1/);
  // Two databases of one server are one cluster: the second shard would wait for the first one's lock.
  refused('1/6 2/6', `${url(5432)} postgres://u:p@localhost/other`, /share a PostgreSQL server/);
});

test('e2e lanes: together they hold every test of the whole run once; a lost, doubled or empty set is refused', () => {
  const lanes = (...ids) => ids.map((l, i) => ({ name: `l${i}`, ids: l }));
  assert.deepEqual(plan(['a', 'b', 'c'], lanes(['c', 'a'], ['b'])).map((l) => l.name), ['l0', 'l1']);
  // A lane without tests (a PR that runs selected specs) is left out.
  assert.deepEqual(plan(['a'], lanes(['a'], [])).map((l) => l.name), ['l0']);
  assert.throws(() => plan(['a', 'b', 'c'], lanes(['a'], ['b'])), /hold 2 tests, the whole run 3/);
  assert.throws(() => plan(['a', 'b'], lanes(['a', 'b'], ['b'])), /every project needs one lane/);
  assert.throws(() => plan([], lanes([], [])), /no tests found/);
});

test('e2e lanes: the ids come from nested suites and name the project', () => {
  const spec = (id, projectName) => ({ id, tests: [{ projectName }] });
  assert.deepEqual(testIds({ suites: [{ specs: [spec('2', 'chromium')], suites: [{ specs: [spec('1', 'chromium-load')] }] }] }), [
    'chromium 2',
    'chromium-load 1',
  ]);
});

test('e2e lanes: a change of the script that runs them runs the e2e, in the PR and on main', () => {
  for (const f of ['tools/ci-gates/parallel.mjs', 'apps/web/e2e/run.mjs']) {
    assert.match(f, E2E_HARNESS);
    assert.equal(e2eMainNeeded([f]), true, f);
  }
  assert.equal(e2eMainNeeded(['tools/ci-gates/coverage.mjs']), false);
});
