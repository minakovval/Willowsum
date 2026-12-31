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
  for (const patch of [{ host: 'https://x.io' }, { host: 'a..b' }, { host: 'u:p@example.test' }, { path: '../x' }, { path: 'a b' }, { name: 'API' }, { tag: 'latest' }, { tag: 'abcdef' }, { tag: undefined }])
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

test('CICD-05@cloud FR1: a head whose heavy tests were put off (draft PR) gives no image; the full run after it does', () => {
  const marker = (id, conclusion) => ({ id, name: 'heavy-tests-deferred', conclusion, check_suite: { id } });
  assert.deepEqual(checkGreen([...green, marker(1, 'success')]).problems, ['heavy-tests-deferred: api integration and e2e have not run']);
  // a skipped marker alone may come from another PR on the same commit; a heavy job after the deferral is the proof
  assert.equal(checkGreen([...green, marker(1, 'success'), marker(2, 'skipped')]).ok, false);
  assert.equal(checkGreen([...green, marker(1, 'success'), marker(2, 'skipped'), { id: 3, name: 'e2e', conclusion: 'success', check_suite: { id: 2 } }, { id: 4, name: 'api', conclusion: 'success', check_suite: { id: 2 } }]).ok, true);
});

test('CICD-05@cloud FR1: the required jobs are the jobs of the PR workflows', () => {
  const names = [...jobNames(read('.github/workflows/pr-checks.yml')), ...jobNames(read('.github/workflows/pr-description.yml'))];
  for (const j of REQUIRED_JOBS) assert.ok(names.includes(j) || names.some((n) => n.startsWith(`${j} `)), j);
});

test('CICD-05@cloud FR1: the required jobs are exactly the ones AGENTS.md step 6 lists', () => {
  const listed = /All CI checks green \(jobs ([^)]+)\)/.exec(read('AGENTS.md').replace(/\n\s*/g, ' '))?.[1] ?? '';
  assert.deepEqual([...listed.matchAll(/`([\w-]+)`/g)].map((m) => m[1]).sort(), [...REQUIRED_JOBS].sort());
});

test('CICD-05@cloud FR1: only check runs of GitHub Actions count — a run of the same name from another app proves nothing', () => {
  const actions = green.map((r) => ({ ...r, app: { slug: 'github-actions' } }));
  assert.equal(checkGreen(actions).ok, true);
  const foreign = actions.map((r) => (r.name === 'secrets' ? { ...r, app: { slug: 'some-other-app' } } : r));
  assert.deepEqual(checkGreen(foreign).problems, ['secrets: no run']);
  assert.equal(checkGreen([...actions, { name: 'api', conclusion: 'failure', app: { slug: 'some-other-app' } }]).ok, true, 'a foreign run neither proves nor blocks');
});

test('ACC-01 FR 12: the production web build needs a well-formed CAPTCHA site key, checked in the web job before the install', () => {
  assert.equal(checkCaptchaKey('0x4AAAAAAAexample_key'), '0x4AAAAAAAexample_key');
  for (const bad of ['', '  ', undefined, 'short', 'has space in it', 'x'.repeat(200)]) assert.throws(() => checkCaptchaKey(bad), /VITE_CAPTCHA_SITE_KEY/);
  const web = /^  web:\n((?: {4}.*\n|\s*\n)*)/m.exec(code(wf))?.[1] ?? '';
  const check = web.indexOf('node tools/release-build/index.mjs captcha-key');
  assert.ok(check > 0, 'the web job runs the check');
  assert.ok(check < web.indexOf('pnpm install'), 'before the install');
});

// The build jobs; the push job `api-push` (CICD-12@cloud FR 11, C5c) is checked in tools/pr-rules/test/cicd12-secrets.test.mjs.
const BUILD_JOBS = ['verify', 'web', 'api-image'];
const jobOf = (j) => new RegExp(`^  ${j}:\\n((?: {4}.*\\n|\\s*\\n)*)`, 'm').exec(code(wf))?.[1] ?? '';

test('CICD-05@cloud FR1 / CICD-12: the workflow runs only by hand on main, never on a pull request; the build jobs hold no secret', () => {
  const c = code(wf);
  assert.match(c, /^on:\n {2}workflow_dispatch:\n/m);
  assert.doesNotMatch(c, /pull_request|pull_request_target|^\s+push:|schedule:|workflow_run/m, 'a `push:` trigger, not the job api-push');
  assert.match(c, /^permissions: \{\}$/m, 'nothing by default');
  assert.match(c, /if: \$\{\{ github\.repository == 'minakovval\/Willowsum' && github\.ref == 'refs\/heads\/main' \}\}/);
  for (const j of BUILD_JOBS) {
    const block = jobOf(j);
    assert.ok(block, j);
    assert.deepEqual([...block.matchAll(/\bsecrets\.([A-Za-z0-9_]+)/g)].map((m) => m[1]), [], `${j}: no secret`);
    assert.doesNotMatch(block, /id-token/, `${j}: no cloud token`);
    assert.doesNotMatch(block, /environment:/, `${j}: no environment that holds cloud secrets`);
  }
});

test('CICD-12@cloud FR 11 (security review #2046): only a manual run starts the workflow; no other workflow can call the push job', () => {
  const on = /^on:\n((?: {2}.*\n)*)/m.exec(code(wf))?.[1] ?? '';
  assert.deepEqual([...on.matchAll(/^ {2}([a-z_]+):/gm)].map((m) => m[1]), ['workflow_dispatch']);
});

test('CICD-05@cloud FR1: the build jobs push nothing, and nothing in the workflow calls the server (delivery is delivery.yml)', () => {
  for (const j of BUILD_JOBS) assert.doesNotMatch(jobOf(j), /docker (login|push)|skopeo|buildx[^\n]*--push|type=registry|push=true|oci /i, j);
  assert.doesNotMatch(code(wf), /run-command|instance-agent|ssh\b/i);
});

test('CICD-05@cloud FR1: the API image is handed to the push job with its digest, the tarball hash and the checked registry reference', () => {
  const job = jobOf('api-image');
  assert.match(job, /^ {6}digest: \$\{\{ steps\.image\.outputs\.digest \}\}$/m);
  assert.match(job, /^ {6}tarball: \$\{\{ steps\.image\.outputs\.tarball \}\}$/m);
  assert.match(job, /^ {6}ref: \$\{\{ steps\.image\.outputs\.ref \}\}$/m);
  assert.match(job, /ref="\$\(node tools\/release-build\/index\.mjs image-ref\)"/, 'an assignment: a malformed variable fails the job');
  assert.match(job, /REGISTRY_HOST: \$\{\{ vars\.OCI_REGISTRY_HOST \}\}/);
  assert.match(job, /REGISTRY_PATH: \$\{\{ vars\.OCI_REGISTRY_PATH \}\}/);
  assert.match(jobOf('api-push'), /^ {4}if: [^\n]*&& vars\.OCI_REGISTRY_HOST != '' \}\}$/m, 'no push until the owner sets the registry');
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

test('ACC-01 FR 12: the web build is build:production with the key from a repository variable', () => {
  const c = code(wf);
  assert.match(c, /VITE_CAPTCHA_SITE_KEY: \$\{\{ vars\.VITE_CAPTCHA_SITE_KEY \}\}/);
  assert.match(c, /pnpm --filter @willowsum\/web build:production/);
  assert.doesNotMatch(c, /VITE_CAPTCHA_SITE_KEY: \$\{\{ secrets/);
});

test('CICD-12: every action is pinned to a full commit hash, every container image by digest, and every job states its own permissions', () => {
  for (const m of code(wf).matchAll(/uses: (\S+)/g)) assert.match(m[1], /@[0-9a-f]{40}$/, m[1]);
  const images = [...code(wf).matchAll(/docker run (?:--?[\w-]+ )*(\S+)|image=(\S+)/g)].map((m) => m[1] ?? m[2]);
  assert.ok(images.length >= 2, 'binfmt and BuildKit');
  for (const i of images) assert.match(i, /:[\w.-]+@sha256:[0-9a-f]{64}$/, i);
  for (const j of ['verify', 'web', 'api-image']) {
    const block = new RegExp(`^  ${j}:\\n((?: {4}.*\\n|\\s*\\n)*)`, 'm').exec(code(wf))?.[1];
    assert.match(block ?? '', /^ {4}permissions:\n {6}contents: read/m, j);
    assert.doesNotMatch(block, /: write/, `${j} writes nothing`);
  }
});

test('CICD-05@cloud FR1: the registry repository is private, without the unsupported immutability flag, created by the owner root and never by CI', () => {
  const body = code(read('infra/start-owner/registry.tf'));
  assert.match(body, /resource "oci_artifacts_container_repository" "api"/);
  assert.doesNotMatch(body, /\b(count|for_each)\s*=/);
  assert.match(body, /compartment_id\s*=\s*local\.compartment_id\n/);
  assert.match(body, /display_name\s*=\s*local\.registry_repository\n/);
  assert.match(body, /is_public\s*=\s*false/);
  assert.doesNotMatch(body, /is_immutable/, 'Oracle does not support the flag');
  assert.doesNotMatch(code(read('infra/start/registry.tf')), /is_immutable/);
  assert.match(body, /freeform_tags\s*=\s*local\.tags/);
  assert.match(body, /lifecycle \{\s*prevent_destroy = true\s*\}/);
  assert.match(read('infra/start-owner/locals.tf'), /registry_repository\s+= "\$\{local\.name\}\/api"/);
  // The older declaration in infra/start stays switched off: CI has no right to create a repository.
  assert.match(code(read('infra/start/registry.tf')), /count\s*=\s*var\.registry_enabled \? 1 : 0/);
  assert.match(read('infra/start/variables.tf'), /variable "registry_enabled" \{[^}]*default\s*=\s*false/s);
  assert.doesNotMatch(read('infra/start/env/production.tfvars'), /registry_enabled/, 'still off in production');
});
