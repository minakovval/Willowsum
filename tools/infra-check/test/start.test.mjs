// Static rules for the «Старт» infrastructure (infra/start). `tofu fmt` and `tofu validate` run in CI.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { REPO_ROOT, START_DIR, allBlocks, code, resources, tfFiles, tfvars } from '../lib/hcl.mjs';

const ENVS = ['production'];
const envVars = Object.fromEntries(ENVS.map((e) => [e, tfvars(path.join(START_DIR, 'env', `${e}.tfvars`))]));
const versions = fs.readFileSync(path.join(START_DIR, 'versions.tf'), 'utf8');

test('CICD-03 FR3/FR4: OpenTofu and the OCI provider are pinned to exact versions', () => {
  assert.match(versions, /required_version\s*=\s*"= \d+\.\d+\.\d+"/);
  assert.match(versions, /source\s*=\s*"oracle\/oci"\s*\n\s*version\s*=\s*"= \d+\.\d+\.\d+"/);
});

test('CICD-07 FR1 / Q-068 «а»: one environment, production; no staging stack', () => {
  assert.equal(envVars.production.environment, 'production');
  assert.equal(fs.existsSync(path.join(START_DIR, 'env/staging.tfvars')), false, 'no staging values');
  assert.match(fs.readFileSync(path.join(START_DIR, 'variables.tf'), 'utf8'), /var\.environment == "production"/);
});

test('NFR-17 / Q-065 «а»: data in Madrid, copies in separate Madrid buckets, no Frankfurt anywhere', () => {
  assert.match(envVars.production.region, /^eu-madrid-\d+$/, 'primary region is Madrid (NFR-17)');
  assert.equal(envVars.production.region, 'eu-madrid-3', 'the real home region');
  const all = [...tfFiles().map((f) => code(f.text)), code(fs.readFileSync(path.join(START_DIR, 'env/production.tfvars'), 'utf8'))];
  for (const t of all) assert.doesNotMatch(t, /frankfurt|backup_region|oci\.backup/i);
  assert.equal(allBlocks().filter((b) => b.kind === 'provider').length, 1, 'one provider, one region');
  for (const b of resources('oci_objectstorage_bucket')) assert.doesNotMatch(b.body, /provider\s*=/, b.labels[1]);
  assert.deepEqual(resources('oci_objectstorage_bucket').map((b) => b.labels[1]).sort(), ['backups', 'files', 'secrets_backup']);
});

test('Q-064 «в»: the manual server is not managed: no compute or disk resource in the CI root', () => {
  for (const f of tfFiles()) {
    assert.doesNotMatch(code(f.text), /resource\s+"oci_core_(instance|instance_configuration|instance_pool|volume|boot_volume|volume_attachment|public_ip|vnic_attachment)"/, f.name);
    assert.doesNotMatch(code(f.text), /^\s*import\s*\{/m, `${f.name}: the server is not imported`);
  }
  const variables = fs.readFileSync(path.join(START_DIR, 'variables.tf'), 'utf8');
  const d = /variable "tenancy_ocid"\s*\{([^]*?)\n\}/.exec(variables)?.[1];
  assert.ok(d, 'tenancy_ocid is declared');
  assert.doesNotMatch(d, /^\s*default\s*=/m, 'tenancy_ocid: no default');
  assert.ok(!('tenancy_ocid' in envVars.production), 'tenancy_ocid is not in tfvars');
  assert.match(fs.readFileSync(path.join(START_DIR, 'env/secrets.tfvars.example'), 'utf8'), /tenancy_ocid\s*=\s*"<[^"]*>"/, 'placeholders only');
});

test('C2b: the CI root holds no IAM (dynamic group, policy), budget or quota, and none of their variables', () => {
  const forbidden = /^(oci_identity_(dynamic_group|policy|user|group|api_key|auth_token|customer_secret_key|domain\w*|identity_provider)|oci_budget_\w+|oci_limits_\w+|oci_identity_compartment_\w+)$/;
  for (const b of allBlocks()) {
    if (b.kind === 'resource') assert.doesNotMatch(b.labels[0], forbidden, `${b.labels.join('.')} belongs to the owner root`);
  }
  const variables = fs.readFileSync(path.join(START_DIR, 'variables.tf'), 'utf8');
  for (const v of ['server_ocid', 'budget_amount', 'budget_alert_recipients', 'quota_statements']) {
    assert.doesNotMatch(variables, new RegExp(`variable "${v}"`), v);
    assert.ok(!(v in envVars.production), `${v} is not in the CI root's tfvars`);
  }
  for (const f of ['access.tf', 'limits.tf']) assert.equal(fs.existsSync(path.join(START_DIR, f)), false, `${f} moved to infra/start-owner`);
});

test('C2b: the files bucket and its lifecycle rules wait for the owner root (owner_iam_applied), the rest does not', () => {
  const variables = fs.readFileSync(path.join(START_DIR, 'variables.tf'), 'utf8');
  assert.match(/variable "owner_iam_applied"\s*\{([^]*?)\n\}/.exec(variables)?.[1] ?? '', /default\s*=\s*false/);
  assert.equal(envVars.production.owner_iam_applied, undefined, 'tfvars parser reads numbers and strings only; checked as text below');
  assert.match(fs.readFileSync(path.join(START_DIR, 'env/production.tfvars'), 'utf8'), /^owner_iam_applied\s*=\s*true\s*$/m, 'true: the owner applied the owner root on 2026-12-10');
  const gated = [['oci_objectstorage_bucket', 'files', /count\s*=\s*var\.owner_iam_applied \? 1 : 0/], ['oci_objectstorage_object_lifecycle_policy', 'files', /count\s*=\s*var\.owner_iam_applied \? 1 : 0/], ['oci_objectstorage_object_lifecycle_policy', 'backups', /for_each\s*=\s*var\.owner_iam_applied \?/]];
  for (const [type, name, re] of gated) assert.match(resources(type).find((r) => r.labels[1] === name).body, re, `${type}.${name}`);
  for (const name of ['backups', 'secrets_backup']) assert.doesNotMatch(resources('oci_objectstorage_bucket').find((r) => r.labels[1] === name).body, /owner_iam_applied/, `${name} does not wait`);
  for (const f of tfFiles()) assert.doesNotMatch(code(f.text), /oci_identity_policy/, `${f.name}: no reference to a policy that lives in the other root`);
});

test('Q-064 / CICD-04: the IaC compartment is never the tenancy root and cannot be destroyed by a plan', () => {
  const variables = fs.readFileSync(path.join(START_DIR, 'variables.tf'), 'utf8');
  assert.match(variables, /variable "compartment_ocid"[^]*?ocid1\\\\\.compartment\\\\\./);
  const [c] = resources('oci_identity_compartment');
  assert.match(c.body, /enable_delete\s*=\s*false/);
  assert.match(c.body, /lifecycle\s*\{[^}]*prevent_destroy\s*=\s*true/s);
});

test('Q-064 «в» / owner decision «в» on SSH: IaC adds no SSH rule, no SSH key and no network of its own', () => {
  for (const f of tfFiles()) {
    assert.doesNotMatch(code(f.text), /ssh_authorized_keys|resource\s+"oci_core_(security_list|default_security_list|vcn|subnet|network_security_group[a-z_]*)"/, f.name);
  }
});

test('CICD-07 FR2 / NFR-16: copies and old file versions are kept 35 days, then expire', () => {
  assert.match(fs.readFileSync(path.join(START_DIR, 'variables.tf'), 'utf8'), /backup_retention_days == 35/);
  const policies = resources('oci_objectstorage_object_lifecycle_policy');
  assert.ok(policies.length >= 2);
  for (const p of policies) {
    for (const rule of p.body.split(/\n\s*rules\s*\{/).slice(1)) {
      assert.match(rule, /time_amount\s*=\s*var\.backup_retention_days/, `${p.labels[1]}: retention`);
      assert.match(rule, /time_unit\s*=\s*"DAYS"/);
    }
  }
  const backups = policies.find((p) => p.labels[1] === 'backups');
  assert.match(backups.body, /target\s*=\s*"objects"/);
  const files = policies.find((p) => p.labels[1] === 'files');
  assert.match(files.body, /target\s*=\s*"previous-object-versions"/);
});

test('ARC-06 FR5 / CICD-07 FR2: copy buckets keep no hidden versions, so a copy is gone after exactly 35 days', () => {
  for (const b of resources('oci_objectstorage_bucket').filter((x) => ['backups', 'secrets_backup'].includes(x.labels[1]))) {
    assert.match(b.body, /versioning\s*=\s*"Disabled"/, b.labels[1]);
  }
});

test('NFR-16 / CICD-07 FR2: a retention rule keeps every copy for 35 days, so nobody can delete it earlier', () => {
  const copies = resources('oci_objectstorage_bucket').filter((x) => ['backups', 'secrets_backup'].includes(x.labels[1]));
  assert.equal(copies.length, 2);
  for (const b of copies) {
    assert.match(
      b.body,
      /retention_rules\s*\{[^]*?duration\s*\{\s*time_amount\s*=\s*var\.backup_retention_days\s*time_unit\s*=\s*"DAYS"/,
      b.labels[1],
    );
    assert.doesNotMatch(b.body, /time_rule_locked/, `${b.labels[1]}: not locked, still adjustable by a reviewed PR`);
  }
});

test('ARC-06 FR4: every bucket is private; the files bucket is encrypted with the storage key', () => {
  const buckets = resources('oci_objectstorage_bucket');
  assert.equal(buckets.length, 3);
  for (const b of buckets) {
    assert.match(b.body, /access_type\s*=\s*"NoPublicAccess"/, b.labels[1]);
  }
  const files = buckets.find((b) => b.labels[1] === 'files');
  assert.match(files.body, /kms_key_id\s*=\s*oci_kms_key\.storage\.id/);
  assert.match(files.body, /versioning\s*=\s*"Enabled"/, 'deleted user files stay recoverable for the retention period');
});

test('ARC-06 FR1 / CICD-12 FR4: the master key lives in managed KMS, HSM-protected, AES-256', () => {
  const keys = resources('oci_kms_key');
  assert.deepEqual(keys.map((k) => k.labels[1]).sort(), ['master', 'storage']);
  for (const k of keys) {
    assert.match(k.body, /protection_mode\s*=\s*"HSM"/, k.labels[1]);
    assert.match(k.body, /algorithm\s*=\s*"AES"/);
    assert.match(k.body, /length\s*=\s*32/);
  }
});

test('CICD-07 FR2 / ARC-06 FR1: the vault, keys, buckets and the compartment cannot be destroyed by a plan', () => {
  const guarded = [
    ['oci_kms_vault', 'main'],
    ['oci_kms_key', 'master'],
    ['oci_kms_key', 'storage'],
    ['oci_objectstorage_bucket', 'files'],
    ['oci_objectstorage_bucket', 'backups'],
    ['oci_objectstorage_bucket', 'secrets_backup'],
    ['oci_identity_compartment', 'env'],
  ];
  for (const [type, name] of guarded) {
    const r = resources(type).find((x) => x.labels[1] === name);
    assert.ok(r, `${type}.${name} exists`);
    assert.match(r.body, /lifecycle\s*\{[^}]*prevent_destroy\s*=\s*true/s, `${type}.${name} has prevent_destroy`);
  }
});

test('CICD-12 FR1: no credentials, tenancy identifiers or OCIDs in the code', () => {
  for (const f of [...tfFiles(), ...ENVS.map((e) => ({ name: `${e}.tfvars`, text: fs.readFileSync(path.join(START_DIR, 'env', `${e}.tfvars`), 'utf8') }))]) {
    // The one OCID allowed in the code is the compartment of production (owner, 2026-12-10: an address, not a secret).
    const body = code(f.text).replace(/^compartment_ocid\s*=\s*"ocid1\.compartment\.oc1\.\.[a-z0-9]+"$/m, '');
    assert.doesNotMatch(body, /ocid1\.[a-z]+\.oc1\./, `${f.name}: no hard-coded OCID`);
    assert.doesNotMatch(body, /(private_key|fingerprint|user_ocid|password)\s*=/i, `${f.name}: no credentials`);
  }
  const provider = fs.readFileSync(path.join(START_DIR, 'providers.tf'), 'utf8');
  assert.doesNotMatch(code(provider), /tenancy_ocid|user_ocid|private_key|fingerprint/);
});

test('CICD-12: state and plans are encrypted on the client, enforced, with a passphrase from outside', () => {
  assert.match(versions, /key_provider "pbkdf2" "state"\s*\{\s*passphrase\s*=\s*var\.state_passphrase/);
  assert.match(versions, /state\s*\{\s*method\s*=\s*method\.aes_gcm\.state\s*enforced\s*=\s*true/);
  assert.match(versions, /plan\s*\{\s*method\s*=\s*method\.aes_gcm\.state\s*enforced\s*=\s*true/);
  const variables = fs.readFileSync(path.join(START_DIR, 'variables.tf'), 'utf8');
  assert.match(variables, /variable "state_passphrase"[^]*?sensitive\s*=\s*true/);
  assert.match(versions, /backend "s3" \{\}/, 'backend details are not in the code');
});

test('CICD-07 FR1: every resource is tagged with its environment and «managed by OpenTofu»', () => {
  const taggable = allBlocks().filter(
    (b) => b.kind === 'resource' && !/lifecycle_policy$/.test(b.labels[0]) && b.labels[0] !== 'oci_identity_policy' && b.labels[0] !== 'oci_core_route_table',
  );
  for (const r of taggable) assert.match(r.body, /freeform_tags\s*=\s*local\.tags/, `${r.labels.join('.')}`);
  assert.match(fs.readFileSync(path.join(START_DIR, 'compartment.tf'), 'utf8'), /"willowsum-managed-by" = "opentofu"/);
});

test('CICD-12 FR1: filled-in backend configs, state and plans are git-ignored', () => {
  for (const file of ['infra/start/env/production.s3.tfbackend', 'infra/start/.terraform/x', 'infra/start/x.tfstate', 'infra/start/x.tfplan']) {
    assert.equal(spawnSync('git', ['check-ignore', '-q', file], { cwd: REPO_ROOT }).status, 0, file);
  }
});

test('CICD-03 FR3: the CI job installs OpenTofu with an action pinned to a full commit hash and the same version', () => {
  const wf = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/pr-checks.yml'), 'utf8');
  assert.match(wf, /uses: opentofu\/setup-opentofu@[0-9a-f]{40} # v\d+\.\d+\.\d+/);
  const version = /required_version\s*=\s*"= ([\d.]+)"/.exec(versions)[1];
  assert.match(wf, new RegExp(`tofu_version: "${version.replaceAll('.', '\\.')}"`));
});
