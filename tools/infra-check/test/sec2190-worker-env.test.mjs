// Security review of PR #2243 (#2190): worker.env holds the database owner's connection. A line `docker compose` cannot
// parse is quoted in its error, and the delivery workflow prints that output, so the delivery refuses it by itself first.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';
import { release } from '../lib/release-harness.mjs';

const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const CANARY = ['canary', '2243'].join('-');
const URL_ = `postgres://ws_migrate:${CANARY}@10.213.0.1:5432/willowsum`;

test('#2190: a malformed worker.env is refused before anything changes, and its value is in no output', () => {
  for (const text of [
    `"WS_ERASURE_ADMIN_URL=${URL_}"\n`, `WS_ERASURE_ADMIN_URL="${URL_}\n`, `WS_ERASURE_ADMIN_URL='${URL_}'\n`,
    `WS ERASURE_ADMIN_URL=${URL_}\n`, `${URL_}\n`, `WS_ERASURE_ADMIN_URL=${URL_}$x\n`, `WS_ERASURE_ADMIN_URL=${URL_}\r\n`,
    'WS_ERASURE_ADMIN_URL=\n',
  ]) {
    const r = release({ files: { 'worker.env': text } });
    assert.equal(r.status, 1, JSON.stringify(text));
    assert.match(r.log, /RECORD refused: worker\.env is malformed/);
    assert.doesNotMatch(r.log, /^(compose|pull) /m, 'docker is not called');
    assert.ok(!(r.stdout + r.stderr + r.log).includes(CANARY), JSON.stringify(text));
  }
});

test('#2190: a well-formed worker.env (comments and blank lines allowed) is delivered and its value is in no output, stdout included', () => {
  const r = release({ files: { 'worker.env': `# worker only\n\nWS_ERASURE_ADMIN_URL=${URL_}\n` } });
  assert.equal(r.status, 0, r.stderr + r.log);
  assert.ok(!(r.stdout + r.stderr + r.log).includes(CANARY));
});

test('#2190: compose names worker.env once, in the worker, as an env file; no service gets the variable or the file another way', () => {
  const compose = read('infra/server/compose.app.yaml').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  assert.equal([...compose.matchAll(/worker\.env/g)].length, 1);
  assert.doesNotMatch(compose, /WS_ERASURE_ADMIN_URL/);
  const worker = compose.slice(compose.indexOf('\n  worker:\n'), compose.indexOf('\n  scheduler:\n'));
  assert.deepEqual([...worker.matchAll(/[\w-]+\.env\b/g)].map((m) => m[0]), ['api.env', 'worker.env']);
});
