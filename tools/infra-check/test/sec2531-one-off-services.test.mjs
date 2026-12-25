// Security review of PR #2531 (#2266, ARC-03, NFR-18): what Compose really resolves for every service, not the text of
// the file. The migration role's connection reaches `release` and `erasure` alone, whatever the way (env_file, extends,
// an anchor), and no service drops the limits of x-app. Synthetic values only; no daemon needed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';

const hasCompose = spawnSync('docker', ['compose', 'version']).status === 0;
if (process.env.CI && !hasCompose) throw new Error('docker compose is not installed: the service tests would be skipped');

function services() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec2531-'));
  try {
    fs.copyFileSync(path.join(REPO_ROOT, 'infra/server/compose.app.yaml'), path.join(dir, 'compose.yaml'));
    fs.writeFileSync(path.join(dir, 'migrate.env'), 'DATABASE_URL=postgres://canary-2531\n');
    for (const name of ['api', 'smoke', 'worker']) fs.writeFileSync(path.join(dir, `${name}.env`), `FROM_${name.toUpperCase()}=1\n`);
    const image = `example.invalid/api@sha256:${'0a'.repeat(32)}`;
    const env = { PATH: process.env.PATH, HOME: dir, WS_API_IMAGE: image, WS_API_IMAGE_A: image, WS_API_IMAGE_B: image, WS_RELEASE_IMAGE: image };
    const r = spawnSync('docker', ['compose', '--project-directory', dir, '-f', path.join(dir, 'compose.yaml'), '--profile', '*', 'config', '--format', 'json'], { env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout).services;
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
}

test('#2266, ARC-03 (security): of all services only release and erasure resolve the migration connection, and both are one-off', { skip: !hasCompose }, () => {
  const all = services();
  const holders = Object.keys(all).filter((name) => JSON.stringify(all[name]).includes('canary-2531'));
  assert.deepEqual(holders.sort(), ['erasure', 'release']);
  for (const name of holders) {
    assert.deepEqual(all[name].profiles, ['release'], name);
    assert.equal(all[name].restart, 'no', name);
  }
});

test('#2266, NFR-18 (security): every service, the one-off ones too, resolves to the limits of x-app', { skip: !hasCompose }, () => {
  for (const [name, service] of Object.entries(services())) {
    assert.deepEqual(service.cap_drop, ['ALL'], name);
    assert.deepEqual(service.security_opt, ['no-new-privileges:true'], name);
    assert.equal(service.read_only, true, name);
    for (const key of ['cap_add', 'privileged', 'user', 'volumes', 'ports']) assert.equal(service[key], undefined, `${name}: ${key}`);
  }
});
