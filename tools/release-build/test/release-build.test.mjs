// CICD-05 FR1, NFR-11 FR1, CICD-12 (release cloud C5b): the build rules, the static rules of image-build.yml and of the
// registry repository. Synthetic hashes and runs; nothing is run against GitHub or the cloud.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { REQUIRED_JOBS, checkCaptchaKey, checkFromMain, checkGreen, imageRef, tagOf } from '../lib.mjs';
import { jobNames } from '../../pr-rules/lib/workflows.mjs';

const root = new URL('../../../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), 'utf8');
const code = (t) => t.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const wf = read('.github/workflows/image-build.yml');
const SHA = 'abcdef0123456789abcdef0123456789abcdef01';
const green = REQUIRED_JOBS.map((name) => ({ name, conclusion: 'success' }));

test('CICD-05@cloud FR1: the image tag is the first 7 characters of the commit hash', () => {
  assert.equal(tagOf(SHA), 'abcdef0');
  for (const bad of ['abcdef0', SHA.toUpperCase(), SHA.slice(1), '', null, `${SHA}0`]) assert.throws(() => tagOf(bad), /full lower-case/);
});

test('CICD-05@cloud FR1: the registry reference is host/path/name:tag, and a malformed part fails the build', () => {
  const ok = { host: 'eu-madrid-1.ocir.io', path: 'ns-example/willowsum', name: 'api', tag: 'abcdef0' };
  assert.equal(imageRef(ok), 'eu-madrid-1.ocir.io/ns-example/willowsum/api:abcdef0');
  for (const patch of [{ host: 'https://x.io' }, { host: 'a..b' }, { host: 'u:p@x.io' }, { path: '../x' }, { path: 'a b' }, { name: 'API' }, { tag: 'latest' }, { tag: 'abcdef' }, { tag: undefined }])
    assert.throws(() => imageRef({ ...ok, ...patch }), /malformed|7 lower-case/, JSON.stringify(patch));
});

test('CICD-05@cloud FR1: an image is built only from main — another branch or a commit outside main is refused', () => {
  assert.deepEqual(checkFromMain({ ref: 'refs/heads/main', ancestor: true }), { ok: true });
  assert.equal(checkFromMain({ ref: 'refs/heads/claude/x', ancestor: true }).ok, false);
  assert.equal(checkFromMain({ ref: 'refs/pull/1/merge', ancestor: true }).ok, false);
  assert.equal(checkFromMain({ ref: 'refs/heads/main', ancestor: false }).ok, false);
  assert.equal(checkFromMain({ ref: undefined, ancestor: true }).ok, false);
});

test('CICD-05@cloud FR1: the build needs green CI — every required job has a run; success and skipped pass, anything else blocks', () => {
  assert.deepEqual(checkGreen(green), { ok: true, problems: [] });
  assert.equal(checkGreen(green.map((r) => (r.name === 'e2e' ? { ...r, conclusion: 'skipped' } : r))).ok, true, 'a skipped job counts as passed');
  const failed = checkGreen(green.map((r) => (r.name === 'api' ? { ...r, conclusion: 'failure' } : r)));
  assert.deepEqual(failed.problems, ['api: failure']);
  assert.deepEqual(checkGreen(green.filter((r) => r.name !== 'secrets')).problems, ['secrets: no run']);
  assert.equal(checkGreen([...green, { name: 'api part 2', conclusion: 'cancelled' }]).ok, false, 'a matrix part of a job counts');
  assert.deepEqual(checkGreen([...green.slice(1), { name: 'requirements', conclusion: null }]).problems, ['requirements: not finished']);
  assert.equal(checkGreen(undefined).ok, false);
});

test('CICD-05@cloud FR1: the required jobs are the jobs of the PR workflows', () => {
  const names = [...jobNames(read('.github/workflows/pr-checks.yml')), ...jobNames(read('.github/workflows/pr-description.yml'))];
  for (const j of REQUIRED_JOBS) assert.ok(names.includes(j) || names.some((n) => n.startsWith(`${j} `)), j);
});

test('NFR-11@cloud FR1: the production web build needs a well-formed site key', () => {
  assert.equal(checkCaptchaKey('0x4AAAAAAAexample_key'), '0x4AAAAAAAexample_key');
  for (const bad of ['', '  ', undefined, 'short', 'has space in it', 'x'.repeat(200)]) assert.throws(() => checkCaptchaKey(bad), /VITE_CAPTCHA_SITE_KEY/);
});

test('CICD-05@cloud FR1 / CICD-12: the workflow runs only by hand on main, never on a pull request, and holds no secret', () => {
  const c = code(wf);
  assert.match(c, /^on:\n {2}workflow_dispatch:\n/m);
  assert.doesNotMatch(c, /pull_request|pull_request_target|\bpush:|schedule:|workflow_run/);
  assert.match(c, /^permissions: \{\}$/m, 'nothing by default');
  assert.match(c, /if: \$\{\{ github\.repository == 'minakovval\/Willowsum' && github\.ref == 'refs\/heads\/main' \}\}/);
  assert.deepEqual([...c.matchAll(/\bsecrets\.([A-Za-z0-9_]+)/g)].map((m) => m[1]), [], 'no secret');
  assert.doesNotMatch(c, /id-token/, 'no cloud token');
  assert.doesNotMatch(c, /environment:/, 'not the environment that holds the cloud secrets');
});

test('CICD-05@cloud FR1: this change pushes nothing — no registry login, no push, no deploy call', () => {
  const c = code(wf);
  assert.doesNotMatch(c, /docker (login|push)|buildx[^\n]*--push|type=registry|push=true|oci |ocir\.io|run-command|ssh\b/i);
});

test('CICD-05@cloud FR1: the image is arm64, built from the API Dockerfile with the version, and tagged by the 7-character hash of verify', () => {
  const c = code(wf);
  assert.match(c, /--platform linux\/arm64 -f apps\/api\/Dockerfile/);
  assert.match(c, /--build-arg WS_VERSION="\$WS_VERSION" --build-arg WS_COMMIT="\$WS_COMMIT"/);
  assert.match(c, /TAG: \$\{\{ needs\.verify\.outputs\.tag \}\}/);
  assert.doesNotMatch(c, /inputs\./, 'the tag never comes from free input');
  assert.match(c, /node tools\/release-build\/index\.mjs verify/);
  assert.match(c, /fetch-depth: 0/);
});

test('NFR-11@cloud FR1: the web build is build:production with the key from a repository variable', () => {
  const c = code(wf);
  assert.match(c, /VITE_CAPTCHA_SITE_KEY: \$\{\{ vars\.VITE_CAPTCHA_SITE_KEY \}\}/);
  assert.match(c, /pnpm --filter @willowsum\/web build:production/);
  assert.doesNotMatch(c, /VITE_CAPTCHA_SITE_KEY: \$\{\{ secrets/);
});

test('CICD-12: every action is pinned to a full commit hash and every job states its own permissions', () => {
  for (const m of code(wf).matchAll(/uses: (\S+)/g)) assert.match(m[1], /@[0-9a-f]{40}$/, m[1]);
  for (const j of ['verify', 'web', 'api-image']) {
    const block = new RegExp(`^  ${j}:\\n((?: {4}.*\\n|\\s*\\n)*)`, 'm').exec(code(wf))?.[1];
    assert.match(block ?? '', /^ {4}permissions:\n {6}contents: read/m, j);
    assert.doesNotMatch(block, /: write/, `${j} writes nothing`);
  }
});

test('CICD-05@cloud FR1: the registry repository is private, immutable-tagged and not planned until the owner enables it', () => {
  const tf = read('infra/start/registry.tf');
  const body = code(tf);
  assert.match(body, /resource "oci_artifacts_container_repository" "api"/);
  assert.match(body, /count\s*=\s*var\.registry_enabled \? 1 : 0/);
  assert.match(body, /is_public\s*=\s*false/);
  assert.match(body, /is_immutable\s*=\s*true/);
  assert.match(body, /freeform_tags\s*=\s*local\.tags/);
  const v = read('infra/start/variables.tf');
  assert.match(v, /variable "registry_enabled" \{[^}]*default\s*=\s*false/s);
  assert.doesNotMatch(read('infra/start/env/production.tfvars'), /registry_enabled/, 'still off in production');
});
