// #2257: the application reaches the files bucket with the S3 key of api.env, so whoever takes over the server holds
// that key. Its user is in a group of its own whose one policy statement cannot delete old versions, manage a bucket
// or reach another bucket. Static rules over infra/start-owner: nothing here runs against the cloud.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OWNER_DIR, allBlocks, code, resources, tfFiles } from '../lib/hcl.mjs';

const NAME = '${local.name}-files-app';
const PERMISSIONS = ['OBJECT_CREATE', 'OBJECT_DELETE', 'OBJECT_INSPECT', 'OBJECT_OVERWRITE', 'OBJECT_READ'];

const text = tfFiles(OWNER_DIR).map((f) => code(f.text)).join('\n');
const statements = [...text.matchAll(/"((?:\\.|[^"\\\n])*)"/g)]
  .map((m) => m[1].trim().replace(/\s+/g, ' '))
  .filter((s) => /^(allow|endorse|admit) /i.test(s));
const one = (type) => {
  const found = resources(type, OWNER_DIR);
  assert.equal(found.length, 1, `exactly one ${type}`);
  assert.equal(found[0].labels[1], 'files_app');
  return found[0].body;
};
const attr = (body, name) => new RegExp(`^\\s*${name}\\s*=\\s*(.+?)\\s*$`, 'm').exec(body)?.[1];

test('#2257: the key user has one statement: the files bucket, current-object permissions, no version delete', () => {
  const mine = statements.filter((s) => s.includes('oci_identity_group.files_app') || s.includes('-files-app'));
  assert.equal(mine.length, 1, 'one statement for the group, in any policy');
  const m = /^Allow group \$\{oci_identity_group\.files_app\.name\} to manage objects in \$\{local\.compartment\} where all \{target\.bucket\.name = '\$\{local\.bucket_files\}', any \{([^{}]*)\}\}$/.exec(mine[0]);
  assert.ok(m, `no bucket type, no other bucket, no wider condition: ${mine[0]}`);
  const permissions = m[1].split(', ').map((p) => /^request\.permission = '([A-Z_]+)'$/.exec(p)?.[1] ?? p);
  assert.deepEqual(permissions.sort(), PERMISSIONS);
  const [policy] = resources('oci_identity_policy', OWNER_DIR).filter((p) => p.labels[1] === 'files_app');
  assert.deepEqual([...policy.body.matchAll(/"Allow [^\n]*"/g)].map((x) => x[0].slice(1, -1)), mine, 'the policy of the key holds that one');
  assert.doesNotMatch(policy.body, /\b(count|for_each|dynamic|concat)\b/);
  assert.doesNotMatch(text, /any-(user|group)/i, 'no statement reaches the user around its group');
});

test('#2257: one user in a group of its own, and one membership: nothing else joins either', () => {
  assert.equal(attr(one('oci_identity_user'), 'name'), `"${NAME}"`);
  assert.equal(attr(one('oci_identity_group'), 'name'), `"${NAME}"`);
  const membership = one('oci_identity_user_group_membership');
  assert.equal(attr(membership, 'group_id'), 'oci_identity_group.files_app.id');
  assert.equal(attr(membership, 'user_id'), 'oci_identity_user.files_app.id');
  for (const type of ['oci_identity_user', 'oci_identity_group', 'oci_identity_user_group_membership'])
    assert.doesNotMatch(one(type), /\b(count|for_each)\b/, type);
});

test('#2257: the key user may hold customer secret keys and no other credential, the console password included', () => {
  const body = one('oci_identity_user_capabilities_management');
  assert.equal(attr(body, 'user_id'), 'oci_identity_user.files_app.id');
  const capabilities = Object.fromEntries([...body.matchAll(/^\s*(can_use_[a-z0-9_]+)\s*=\s*(.+?)\s*$/gm)].map((m) => [m[1], m[2]]));
  assert.deepEqual(capabilities, {
    can_use_customer_secret_keys: 'true',
    can_use_console_password: 'false',
    can_use_api_keys: 'false',
    can_use_auth_tokens: 'false',
    can_use_smtp_credentials: 'false',
  });
});

test('#2257: no credential of any user is a resource, so no secret lands in the state', () => {
  const credentials = /^oci_identity_(domains_\w+|customer_secret_key|api_key|auth_token|smtp_credential|ui_password|db_credential|o_auth_client_credential)$/;
  for (const b of allBlocks(OWNER_DIR).filter((x) => x.kind === 'resource')) assert.doesNotMatch(b.labels[0], credentials);
});

test('#2257: the address of the key user is marked sensitive, so a plan does not print it', () => {
  const [email] = allBlocks(OWNER_DIR).filter((b) => b.kind === 'variable' && b.labels[0] === 'files_app_user_email');
  assert.ok(email, 'the variable exists');
  assert.equal(attr(email.body, 'sensitive'), 'true');
  assert.doesNotMatch(email.body, /^\s*default\s*=/m, 'no address in the repository');
});
