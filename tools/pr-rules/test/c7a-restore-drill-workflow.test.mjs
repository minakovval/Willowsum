// Release cloud C7a, part 2 (CICD-07@cloud FR 3, NFR-16@cloud FR 6): the weekly workflow only starts the drill's Run Command
// (owner decision 2026-12-20 «Читає сам сервер»), the policy of its principal names nothing else. The documents are checked in c7a-restore-drill-docs.test.mjs.
import assert from 'node:assert/strict';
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

test('CICD-07@cloud FR 3: the drill image build is a manual run on main, off by default, with no cloud trust, no secret and no push', () => {
  const c = code(read('.github/workflows/drill-image.yml'));
  assert.match(c, /^on:\n {2}workflow_dispatch:\n\npermissions: \{\}$/m);
  assert.doesNotMatch(c, /pull_request|push:|schedule|workflow_run|workflow_call/);
  assert.match(c, /vars\.DRILL_IMAGE_BUILD_ENABLED == 'true'/);
  assert.match(c, /github\.ref == 'refs\/heads\/main'/);
  assert.doesNotMatch(c, /\bsecrets\.|environment:|id-token|docker login|skopeo|docker push|--push|type=registry/);
  assert.match(c, /^ {4}permissions:\n {6}contents: read$/m);
  // the base is pinned by digest, the platform is the server's
  assert.match(c, /@sha256:\[0-9a-f\]\{64\}\$/);
  assert.match(c, /--platform linux\/arm64/);
  assert.match(c, /infra\/server\/backup\/drill-image\/Dockerfile/);
});
