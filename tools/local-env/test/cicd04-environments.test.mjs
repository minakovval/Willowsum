// CICD-04@PoC FR 2-5: the environments. Static checks on the CI job, the compose file, the state generator and
// the infrastructure folder; nothing here starts Docker.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { REPO_ROOT, COMPOSE_FILE } from '../lib/docker.mjs';
import { ENV_FILE, SECRET_KEYS, ensureState } from '../lib/state.mjs';

const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const wf = read('.github/workflows/pr-checks.yml');
const ciJob = /^ {2}local-env:\n((?: {4,}.*\n|\s*\n)*)/m.exec(wf)?.[1] ?? '';
const compose = fs
  .readFileSync(COMPOSE_FILE, 'utf8')
  .split('\n')
  .filter((l) => !l.trimStart().startsWith('#'))
  .join('\n');

test('CICD-04@PoC FR 2: the CI environment is temporary: started in the job, torn down even on failure, fresh synthetic data on every run', () => {
  assert.ok(ciJob.length > 0);
  assert.match(ciJob, /node tools\/local-env\/index\.mjs up/);
  assert.match(ciJob, /- name: Stop the local environment\n\s+if: always\(\)\n\s+run: node tools\/local-env\/index\.mjs down/);
  assert.match(ciJob, /runs-on: ubuntu-latest/);
  assert.doesNotMatch(ciJob, /secrets\./);
  assert.match(ciJob, /synthetic data/);
});

test('CICD-04@PoC FR 2: the CI environment is rebuilt on every PR run, it is not kept between runs', () => {
  assert.match(wf, /^on:\n {2}pull_request:/m);
  assert.doesNotMatch(ciJob, /actions\/cache/);
  assert.doesNotMatch(ciJob, /upload-artifact/);
  assert.match(read('.gitignore'), /^infra\/local\/\.state\/$/m);
});

test('CICD-04@PoC FR 3: production is the owner computer only: no workflow deploys or applies, and the cloud profile is not applied', () => {
  const names = fs.readdirSync(path.join(REPO_ROOT, '.github/workflows'));
  assert.deepEqual(names.filter((n) => /deploy|release|apply/i.test(n)), []);
  assert.match(read('infra/README.md'), /\| \[`start\/`\]\(start\/README\.md\) \|[^\n]*not applied yet/);
});

test('CICD-04@PoC FR 4: the only environments in the repository are local and CI: no staging folder, workflow or compose file', () => {
  const infra = fs.readdirSync(path.join(REPO_ROOT, 'infra'), { withFileTypes: true });
  assert.deepEqual(infra.filter((e) => e.isDirectory() && /staging|stage|prod/i.test(e.name)), []);
  const workflows = fs.readdirSync(path.join(REPO_ROOT, '.github/workflows'));
  assert.deepEqual(workflows.filter((n) => /staging/i.test(n)), []);
  assert.ok(fs.existsSync(COMPOSE_FILE));
});

test('CICD-04@PoC FR 5: every environment has its own secrets: the stack takes them from the environment file, none is written in the compose file', () => {
  const secretLines = [...compose.matchAll(/^\s+[A-Z_]*(?:PASSWORD|SECRET|KEY|USER|AUTH)[A-Z_]*:\s*(.+)$/gm)];
  assert.ok(secretLines.length >= 3);
  for (const m of secretLines.filter((x) => !/^"?(true|false)"?$/.test(x[1]))) assert.match(m[1], /^\$\{WS_LOCAL_[A-Z0-9_]+:\?/, m[0]);
  assert.match(compose, /\$\{WS_LOCAL_PG_PASSWORD:\?/);
});

test('CICD-04@PoC FR 5: two environments (two state directories) never share a secret, a key or a domain-bound value', () => {
  const mk = () => ensureState(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-env-')), '.state')).values;
  const a = mk();
  const b = mk();
  for (const key of SECRET_KEYS) assert.notEqual(a[key], b[key], key);
  assert.equal(ENV_FILE, 'local.env');
});

test('CICD-04@PoC FR 5: real user data never reaches the local or CI stack: the ports are bound to the loopback address only', () => {
  const ports = [...compose.matchAll(/^ {4}ports:\n((?: {6}- .*\n)+)/gm)].flatMap((m) => m[1].split('\n').filter(Boolean).map((l) => l.replace(/^\s+- "?|"$/g, '')));
  assert.ok(ports.length >= 4);
  for (const p of ports) assert.match(p, /^127\.0\.0\.1:/, p);
});
