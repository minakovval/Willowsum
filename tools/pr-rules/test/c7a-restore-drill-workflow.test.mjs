// Release cloud C7a, part 2 (CICD-07@cloud FR 3, NFR-16@cloud FR 6): the weekly workflow only starts the drill's Run Command
// (owner decision 2026-12-20 «Читає сам сервер»), the policy of its principal names nothing else. The documents are checked in c7a-restore-drill-docs.test.mjs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { test } from 'node:test';

const read = (rel) => fs.readFileSync(new URL(`../../../${rel}`, import.meta.url), 'utf8');
const code = (text) => text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const wf = read('.github/workflows/restore-drill.yml');
const tf = code(read('infra/start-owner/access.tf'));
const policy = /resource "oci_identity_policy" "drill" \{[^]*?\n\}\n/.exec(tf)?.[0] ?? '';

test('CICD-07@cloud FR 3: the drill workflow is off by default, starts by the schedule or by hand on main, and asks for nothing but the OIDC token', () => {
  const c = code(wf);
  assert.match(c, /^on:\n {2}schedule:\n {4}- cron: "[^"]+"[^\n]*\n {2}workflow_dispatch:\n/m);
  assert.doesNotMatch(c, /pull_request|push:|workflow_run|workflow_call/);
  assert.match(c, /vars\.OCI_DRILL_ENABLED == 'true'/);
  assert.match(c, /github\.ref == 'refs\/heads\/main'/);
  assert.match(c, /^permissions: \{\}$/m);
  assert.match(c, /^ {4}permissions:\n {6}id-token: write[^\n]*\n {4}env:/m, 'the job has only the OIDC token');
  assert.match(c, /^ {4}environment: restore-drill$/m);
  assert.doesNotMatch(c, /actions\/checkout|setup-node|pnpm|npm /, 'no repository code, no install');
  assert.match(c, /GITHUB_TRIGGERING_ACTOR" = "\$GITHUB_REPOSITORY_OWNER"/, 'a manual start is the owner\'s');
});

test('CICD-07@cloud FR 3: the only command it creates is the drill script without arguments; it reads no bucket, key or secret store', () => {
  const c = code(wf);
  const commands = [...c.matchAll(/--arg t "([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(commands, ['sudo -n /opt/willowsum/restore-drill']);
  assert.doesNotMatch(c, /objectstorage|oracleobjectstorage|rclone|\/n\/|kms\.|vaults|secrets\.oraclecloud|\/opt\/willowsum\/deploy/, 'the server reads the copies, not the session');
  assert.match(c, /iaas\.\$OCI_REGION\.oraclecloud\.com/);
  assert.deepEqual([...c.matchAll(/\bsecrets\.([A-Z_]+)/g)].map((m) => m[1]), ['OCI_EXCHANGE_CLIENT_SECRET']);
  assert.match(c, /curl [^\n]*-K -/, 'the client secret goes to curl on stdin');
  assert.doesNotMatch(c, /curl [^\n]*(-u |--user |-H "Authorization)/);
  for (const v of ['jwt', 'upst']) assert.match(c, new RegExp(`echo "::add-mask::\\$${v}"`));
  assert.match(c, /rm -rf "\$RUNNER_TEMP\/drill-session"/);
  // the result reaches the summary only in the fixed form of the script's line
  assert.match(c, /line_re='\^== restore drill: /);
});

test('CICD-07@cloud FR 3: the policy of the drill principal names only Run Command permissions for the one server, in a group of its own', () => {
  assert.ok(policy, 'oci_identity_policy.drill is missing');
  assert.match(policy, /count\s+= var\.drill_group == "" \? 0 : 1/, 'off until the owner names the group');
  const statements = [...policy.matchAll(/^\s+"(Allow [^"]+)",?$/gm)].map((m) => m[1]);
  assert.equal(statements.length, 1);
  assert.match(statements[0], /^Allow group \$\{var\.drill_group\} to manage instance-agent-command-family in \$\{local\.compartment\} where all \{target\.instance\.id = '\$\{var\.server_ocid\}', any \{/);
  const permissions = [...statements[0].matchAll(/request\.permission = '([A-Z_]+)'/g)].map((m) => m[1]);
  assert.deepEqual(permissions.sort(), ['INSTANCE_AGENT_COMMAND_CREATE', 'INSTANCE_AGENT_COMMAND_EXECUTION_INSPECT', 'INSTANCE_AGENT_COMMAND_EXECUTION_READ', 'INSTANCE_AGENT_COMMAND_INSPECT', 'INSTANCE_AGENT_COMMAND_READ']);
  assert.doesNotMatch(statements[0], /objects|keys|secret|buckets|all-resources|use |read /i);
  assert.match(policy, /local\.drill_group_key != local\.delivery_group_key && local\.drill_group_key != local\.registry_push_group_key/);
  assert.match(policy, /!can\(regex\("willowsum-ci'\?\$", var\.drill_group\)\)/);
  assert.match(read('infra/start-owner/variables.tf'), /variable "drill_group" \{[^}]*default\s+= ""/s);
  assert.doesNotMatch(read('infra/start-owner/env/production.tfvars'), /drill_group/, 'still off in production');
  // the server reads the copies with its own principal: add and read, never delete or overwrite
  const server = /resource "oci_identity_policy" "server" \{[^]*?\n\}\n/.exec(tf)[0];
  const copies = server.split('\n').find((l) => l.includes('target.bucket.name = \'${local.bucket_backups}\''));
  assert.match(copies, /OBJECT_READ/);
  assert.doesNotMatch(copies, /OBJECT_DELETE|OBJECT_OVERWRITE|OBJECT_UPDATE|manage objects in \$\{local\.compartment\}"/);
});

test('CICD-07@cloud FR 3: besides its Run Command the drill principal only reads the properties of the one server', () => {
  const target = /resource "oci_identity_policy" "run_command_target" \{[^]*?\n\}\n/.exec(tf)?.[0] ?? '';
  const statements = [...target.matchAll(/"(Allow group \$\{var\.drill_group\}[^\n]*)",?$/gm)].map((m) => m[1]);
  assert.deepEqual(statements, ["Allow group ${var.drill_group} to read instances in ${local.server_scope} where target.instance.id = '${var.server_ocid}'"]);
});

test('CICD-07@cloud FR 3: the drill image has no default base, one major version of PostgreSQL and no application code', () => {
  const d = code(read('infra/server/backup/drill-image/Dockerfile'));
  assert.match(d, /^ARG PG_IMAGE$/m);
  assert.match(d, /^FROM \$\{PG_IMAGE\}$/m);
  assert.match(d, /apt-get install -y --no-install-recommends pgbackrest/);
  assert.match(d, /^USER postgres$/m);
  assert.doesNotMatch(d, /^(COPY|ADD|ENV|EXPOSE)\b|@sha256:|:latest/m);
});

test('CICD-07@cloud FR 3: a run whose Run Command exits 0 without ` result=ok ` in the result line fails the workflow', () => {
  const c = code(wf);
  assert.match(c, /\[ "\$state" = SUCCEEDED \] && \[ "\$exit_code" = 0 \] && \[\[ "\$line" =~ \\ result=ok\\  \]\]/);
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
