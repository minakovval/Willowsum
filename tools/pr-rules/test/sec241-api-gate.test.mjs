// Security review of PR #241 (pipeline; follow-up #243 item 1): the required check `api` is a gate over the
// matrix job `api-parts`, held by tests so a later edit cannot loosen it silently. Mutants this file kills:
// `test "$PARTS" = "success" || true`, `skipped` accepted as success, `continue-on-error` on the matrix job or on one of
// its steps, the gate no longer depending on `api-parts`, and the gate reading something other than its result.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const ROOT = new URL('../../../', import.meta.url).pathname;
const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/pr-checks.yml'), 'utf8');
const job = (name) => new RegExp(`^ {2}${name}:\\n((?: {4,}.*\\n|\\s*\\n)*)`, 'm').exec(wf)?.[1] ?? '';
const gate = job('api');
const parts = job('api-parts');
const shards = job('api-integration');

/** The shell lines of the gate's run step, comments and blanks dropped. */
const runLines = () => {
  const run = /^ {8}run: \|\n((?: {10}.*\n)+)/m.exec(gate)?.[1] ?? '';
  return run.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
};

test('sec241: the gate `api` needs the parts and runs unless cancelled, so a failed or skipped part cannot pass it unseen', () => {
  assert.ok(gate.length > 0 && parts.length > 0 && shards.length > 0);
  assert.match(gate, /^ {4}needs: \[changes, api-parts, api-integration\]$/m);
  assert.match(gate, /^ {4}if: \$\{\{ !cancelled\(\) && needs\.changes\.outputs\.api != 'false' \}\}$/m);
});

test('sec241: the gate compares the result of the parts with `success` and nothing else decides', () => {
  assert.match(
    gate,
    /^ {8}env:\n {10}PARTS: \$\{\{ needs\.api-parts\.result \}\}\n {10}INTEGRATION: \$\{\{ needs\.api-integration\.result \}\}\n {10}INTEGRATION_NEEDED: \$\{\{ needs\.changes\.outputs\.api_integration \}\}\n {10}DEFERRED: \$\{\{ needs\.changes\.outputs\.deferred \}\}$/m,
  );
  const lines = runLines();
  // The echo, the test of `checks`, the filtered skip (owner and lead, 2026-12-17), the draft's skip (owner, 2026-12-21), and the test of the shards last.
  assert.deepEqual(lines, [
    'echo "api-parts: $PARTS; api-integration: $INTEGRATION (needed: $INTEGRATION_NEEDED, deferred: $DEFERRED)"',
    'test "$PARTS" = "success"',
    'if [ "$INTEGRATION" = "skipped" ] && [ "$INTEGRATION_NEEDED" = "false" ]; then exit 0; fi',
    'if [ "$INTEGRATION" = "skipped" ] && [ "$DEFERRED" = "true" ]; then exit 0; fi',
    'test "$INTEGRATION" = "success"',
  ]);
});

// The gate's script run as GitHub runs it (bash -eo pipefail): it passes only when `checks` passed and the shards
// passed, or were skipped while `changes` said exactly `false` for them. Kills: the filtered skip no longer accepted, a
// skip accepted while needed or without an answer (`changes` failed: empty output), a cancelled or failed shard accepted.
// Owner, 2026-12-21: also skipped while `changes` said exactly `true` for `deferred` (a draft PR; ciVerdict then blocks the merge).
test('sec241 (2026-12-17, 2026-12-21): the gate accepts a skipped shard job only when it was not needed or was deferred', () => {
  const script = runLines().join('\n');
  const gateExit = (PARTS, INTEGRATION, INTEGRATION_NEEDED, DEFERRED) =>
    spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
      env: { PATH: process.env.PATH, PARTS, INTEGRATION, INTEGRATION_NEEDED, DEFERRED },
    }).status;
  const results = ['success', 'failure', 'cancelled', 'skipped', ''];
  for (const parts of results)
    for (const integ of results)
      for (const needed of ['true', 'false', '', 'False', 'false '])
        for (const deferred of ['false', 'true', '', 'True', 'true ']) {
          const pass = parts === 'success' && (integ === 'success' || (integ === 'skipped' && (needed === 'false' || deferred === 'true')));
          assert.equal(gateExit(parts, integ, needed, deferred) === 0, pass, `checks=${parts} integration=${integ} needed=«${needed}» deferred=«${deferred}»`);
        }
});

test('sec241: no `|| true`, `continue-on-error` or `always()` loosens the gate; `skipped` appears only in the two named skips', () => {
  const rest = gate.replace('if [ "$INTEGRATION" = "skipped" ] && [ "$INTEGRATION_NEEDED" = "false" ]; then exit 0; fi', '')
    .replace('if [ "$INTEGRATION" = "skipped" ] && [ "$DEFERRED" = "true" ]; then exit 0; fi', '');
  assert.doesNotMatch(rest, /\bskipped\b.*=|=.*\bskipped\b/);
  assert.doesNotMatch(gate, /\|\|\s*true|;\s*true\b|continue-on-error|always\(\)|set \+e/);
  assert.doesNotMatch(gate, /^ {4}continue-on-error:/m);
  // One step only: no second step can turn the result around.
  assert.equal((gate.match(/^ {6}- /gm) ?? []).length, 1);
});

test('sec241: neither the matrix jobs `api-parts` and `api-integration` nor any of their steps may fail without failing the job', () => {
  for (const b of [parts, shards]) {
    // A failing shard must fail its job (and so the gate): no `continue-on-error`, at job or step level.
    assert.doesNotMatch(b, /continue-on-error:\s*(?!false\b)/);
    // `fail-fast: false` only lets the other shards report; it does not make a failed shard pass.
    assert.match(b, /^ {6}fail-fast: false/m);
  }
  // Every shard runs the integration tests, unconditionally and not behind `||`.
  // The script fails when any shard fails (ci-parallel.test.mjs).
  assert.match(shards, /^ {8}run: node tools\/ci-gates\/integration-shards\.mjs$/m);
  assert.doesNotMatch(shards, /integration-shards[^\n]*\|\||^ {8}if:/m);
  // The shards are skipped only by the filter (`api` needed and `api_integration` not exactly `false`) or on a draft
  // (`deferred` exactly `true`), unless cancelled.
  assert.match(shards, /^ {4}needs: changes$/m);
  assert.match(
    shards,
    /^ {4}if: \$\{\{ !cancelled\(\) && needs\.changes\.outputs\.api != 'false' && needs\.changes\.outputs\.api_integration != 'false' && needs\.changes\.outputs\.deferred != 'true' \}\}$/m,
  );
});

test('sec241: the part jobs `api-parts` and `api-integration` are not required checks by name, the gate is', () => {
  assert.match(parts, /^ {4}name: api \$\{\{ matrix\.part \}\}$/m);
  assert.match(shards, /^ {4}name: api \$\{\{ matrix\.part \}\}$/m);
  assert.match(gate, /runs-on: ubuntu-latest/);
});
