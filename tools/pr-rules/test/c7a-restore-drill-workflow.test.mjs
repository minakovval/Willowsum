// Release cloud C7a, part 2 (CICD-07@cloud FR 3, NFR-16@cloud FR 6): only the server itself starts the weekly drill (owner decision
// 2027-01-01 «Сервер сам, за таймером»): nothing in GitHub or the cloud can. Also the drill image build. The timer is checked in
// tools/infra-check/test/server-restore-drill.test.mjs, the documents in c7a-restore-drill-docs.test.mjs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { test } from 'node:test';

const read = (rel) => fs.readFileSync(new URL(`../../../${rel}`, import.meta.url), 'utf8');
const code = (text) => text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const files = (dir, re) => fs.readdirSync(new URL(`../../../${dir}`, import.meta.url), { recursive: true })
  .filter((n) => re.test(n) && !n.includes('.terraform')).map((n) => `${dir}/${n}`);

test('CICD-07@cloud FR 3: no workflow starts the drill or names its former environment and switch', () => {
  assert.ok(!fs.existsSync(new URL('../../../.github/workflows/restore-drill.yml', import.meta.url)));
  for (const f of files('.github/workflows', /\.ya?ml$/)) {
    assert.doesNotMatch(code(read(f)), /environment:\s*restore-drill|OCI_DRILL|\/opt\/willowsum\/restore-drill|willowsum-restore-drill/, f);
  }
});

test('CICD-07@cloud FR 3: no cloud policy lets anyone run a command on a server or read it for the drill; the server only adds and reads the copies', () => {
  for (const f of files('infra', /\.(tf|tfvars|tfvars\.example)$/)) {
    assert.doesNotMatch(code(read(f)), /instance-agent|drill_group|to read instances/, f);
  }
  const server = /resource "oci_identity_policy" "server" \{[^]*?\n\}\n/.exec(code(read('infra/start-owner/access.tf')))[0];
  const copies = server.split('\n').find((l) => l.includes("target.bucket.name = '${local.bucket_backups}'"));
  assert.match(copies, /OBJECT_READ/);
  assert.doesNotMatch(copies, /OBJECT_DELETE|OBJECT_OVERWRITE|OBJECT_UPDATE|manage objects in \$\{local\.compartment\}"/);
});

test('CICD-07@cloud FR 3: the drill image has no default base, one major version of PostgreSQL and no application code', () => {
  const d = code(read('infra/server/backup/drill-image/Dockerfile'));
  assert.match(d, /^ARG PG_IMAGE$/m);
  assert.match(d, /^FROM \$\{PG_IMAGE\}$/m);
  assert.match(d, /apt-get install -y --no-install-recommends pgbackrest/);
  assert.match(d, /^USER postgres$/m);
  assert.doesNotMatch(d, /^(COPY|ADD|ENV|EXPOSE)\b|@sha256:|:latest/m);
});

/** The build job alone; the push job `drill-push` is checked in cicd12-secrets.test.mjs. */
const buildJob = (c) => c.slice(c.indexOf('\n  build:\n'), c.indexOf('\n  drill-push:\n'));

test('CICD-07@cloud FR 3: the drill image build is a manual run on main, off by default; the build job has no cloud trust, no secret and no push', () => {
  const c = code(read('.github/workflows/drill-image.yml'));
  assert.match(c, /^on:\n {2}workflow_dispatch:\n\npermissions: \{\}$/m);
  assert.doesNotMatch(c, /pull_request|(?<![-\w])push:|schedule|workflow_run|workflow_call/);
  assert.match(c, /vars\.DRILL_IMAGE_BUILD_ENABLED == 'true'/);
  assert.match(c, /github\.ref == 'refs\/heads\/main'/);
  assert.ok(buildJob(c).includes('buildx build'), 'the build job is found');
  assert.doesNotMatch(buildJob(c), /\bsecrets\.|environment:|id-token|docker login|skopeo|docker push|--push|type=registry/);
  assert.match(c, /^ {4}permissions:\n {6}contents: read$/m);
  // the base is pinned by digest, the platform is the server's
  assert.match(c, /@sha256:\[0-9a-f\]\{64\}\$/);
  assert.match(c, /--platform linux\/arm64/);
  assert.match(c, /infra\/server\/backup\/drill-image\/Dockerfile/);
});

test('CICD-07@cloud FR 3: the drill image build stops on a base image without a digest and on a tarball without exactly one manifest', () => {
  const c = code(read('.github/workflows/drill-image.yml'));
  assert.match(c, /\[\[ "\$PG_IMAGE" =~ \^\[a-z0-9\.\/_-\]\+\(:\[A-Za-z0-9\._-\]\+\)\?@sha256:\[0-9a-f\]\{64\}\$ \]\] \\\n\s+\|\| \{ echo "::error::[^"]*"; exit 1; \}/);
  assert.match(c, /\[\[ "\$digest" =~ \^sha256:\[0-9a-f\]\{64\}\$ \]\] \|\| \{ echo "::error::[^"]*"; exit 1; \}/);
});

test('CICD-07@cloud FR 3: the drill image build runs only in this repository, its build job holds only contents: read, refuses an unpinned base and runs privileged containers by digest', () => {
  const c = code(read('.github/workflows/drill-image.yml'));
  assert.match(c, /if: \$\{\{ github\.repository == 'minakovval\/Willowsum' && /);
  // the job's permissions are exactly contents: read (an added line such as packages: write fails)
  assert.match(c, /^ {4}permissions:\n {6}contents: read\n {4}env:$/m);
  assert.doesNotMatch(buildJob(c), /: write\b/);
  assert.deepEqual([...c.matchAll(/([a-z-]+): write\b/g)].map((m) => m[1]), ['id-token'], 'one write right in the workflow: the push job token');
  // the base check is run as written: a tag, a missing value or a shell tail fail it; a digest passes
  const step = c.match(/- name: The base image is pinned by digest[^\n]*\n {8}run: \|\n((?: {10}[^\n]*\n)+)/);
  assert.ok(step, 'the base check step exists');
  const script = step[1].replace(/^ {10}/gm, '');
  const pin = `postgres:16@sha256:${'a'.repeat(64)}`;
  const check = (v) => spawnSync('bash', ['-c', script], { env: { PATH: process.env.PATH, PG_IMAGE: v }, encoding: 'utf8' }).status;
  assert.equal(check(pin), 0);
  for (const bad of ['', 'postgres:16', `${pin};id`, `${pin}\nx`, `postgres:16@sha256:${'a'.repeat(63)}`]) assert.equal(check(bad), 1, JSON.stringify(bad));
  // every privileged container and the BuildKit image are pinned by digest
  const pinned = [...c.matchAll(/docker run --privileged --rm (\S+)|--driver-opt image=(\S+)/g)].map((m) => m[1] ?? m[2]);
  assert.equal(pinned.length, 2);
  for (const image of pinned) assert.match(image, /^[a-z0-9./_-]+:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64}$/);
});

test('CICD-07@cloud FR 3 (sec #2149): the digest filter gives a digest only for exactly one manifest, run as written', () => {
  const c = code(read('.github/workflows/drill-image.yml'));
  const m = c.match(/index\.json \| jq -r '([^']+)'\)"/);
  assert.ok(m, 'the digest filter is in the workflow');
  const one = { digest: `sha256:${'b'.repeat(64)}` };
  const pick = (manifests) =>
    spawnSync('jq', ['-r', m[1]], { input: JSON.stringify({ manifests }), encoding: 'utf8' }).stdout.trim();
  assert.equal(pick([one]), one.digest);
  assert.equal(pick([]), '');
  assert.equal(pick([one, { digest: `sha256:${'c'.repeat(64)}` }]), '', 'two manifests: no digest, the step fails');
});
