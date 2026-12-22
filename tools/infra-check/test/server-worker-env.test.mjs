// #2190: WS_ERASURE_ADMIN_URL lives in /opt/willowsum/app/worker.env, which the worker alone reads (the API and the
// scheduler refuse to start with it). The compose project is resolved by `docker compose config` (no daemon needed) with
// synthetic files; the delivery runs against the fake docker of the release harness.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';
import { release } from '../lib/release-harness.mjs';

const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const CANARY = 'postgres://ws_migrate:canary-2190@10.213.0.1:5432/willowsum';
const hasCompose = spawnSync('docker', ['compose', 'version']).status === 0;
if (process.env.CI && !hasCompose) throw new Error('docker compose is not installed: the worker.env tests would be skipped');

/** The services of the application project as compose resolves them, every profile on. */
function services({ workerEnv }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws2190-'));
  fs.writeFileSync(path.join(dir, 'compose.yaml'), read('infra/server/compose.app.yaml'));
  for (const name of ['api.env', 'migrate.env', 'smoke.env']) fs.writeFileSync(path.join(dir, name), `FROM_${name.split('.')[0].toUpperCase()}=1\n`);
  if (workerEnv) fs.writeFileSync(path.join(dir, 'worker.env'), `WS_ERASURE_ADMIN_URL=${CANARY}\n`);
  const image = `example.invalid/api@sha256:${'0a'.repeat(32)}`;
  const env = { PATH: process.env.PATH, HOME: dir, WS_API_IMAGE: image, WS_API_IMAGE_A: image, WS_API_IMAGE_B: image, WS_RELEASE_IMAGE: image };
  const r = spawnSync('docker', ['compose', '--project-directory', dir, '-f', path.join(dir, 'compose.yaml'), '--profile', 'release', 'config', '--format', 'json'], { env, encoding: 'utf8' });
  fs.rmSync(dir, { recursive: true });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout).services;
}

test('#2190: the worker gets WS_ERASURE_ADMIN_URL and no other service of the application does — both API slots, scheduler, release, smoke, alert, log scan', { skip: !hasCompose }, () => {
  const all = services({ workerEnv: true });
  for (const name of ['api-a', 'api-b', 'worker', 'scheduler', 'release', 'smoke', 'smoke-account', 'alert', 'logscan']) assert.ok(all[name], name);
  assert.equal(all.worker.environment.WS_ERASURE_ADMIN_URL, CANARY);
  assert.equal(all.worker.environment.FROM_API, '1', 'the worker still reads api.env');
  for (const [name, service] of Object.entries(all))
    if (name !== 'worker') assert.ok(!JSON.stringify(service).includes('canary-2190'), `${name} must not get the worker's file`);
});

test('#2190: the proxy project does not know the worker file', () => {
  assert.doesNotMatch(read('infra/server/compose.yaml'), /worker\.env|WS_ERASURE_ADMIN_URL/);
});

test('#2190: without worker.env the project still resolves (first delivery, servers already set up) and the worker reads api.env', { skip: !hasCompose }, () => {
  const all = services({ workerEnv: false });
  assert.equal(all.worker.environment.FROM_API, '1');
  assert.equal(all.worker.environment.WS_ERASURE_ADMIN_URL, undefined);
});

test('#2190: a delivery without the variable says so and goes on; with it, no warning, and the value never reaches the output or the call log', () => {
  for (const files of [{}, { 'worker.env': '' }, { 'worker.env': 'WS_ERASURE_ADMIN_URL=\n' }]) {
    const r = release({ files });
    assert.equal(r.status, 0, r.stderr + r.log);
    assert.match(r.stderr, /^WARNING: no WS_ERASURE_ADMIN_URL in \S+\/worker\.env/m, JSON.stringify(files));
  }
  const r = release({ files: { 'worker.env': `WS_ERASURE_ADMIN_URL=${CANARY}\n` } });
  assert.equal(r.status, 0, r.stderr + r.log);
  assert.doesNotMatch(r.stderr, /WARNING/);
  assert.ok(!(r.stderr + r.log).includes('canary-2190'));
});
