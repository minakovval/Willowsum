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

test('Q-064 «в»: the manual server is not managed: no compute or disk resource, only its OCID as a variable', () => {
  for (const f of tfFiles()) {
    assert.doesNotMatch(code(f.text), /resource\s+"oci_core_(instance|instance_configuration|instance_pool|volume|boot_volume|volume_attachment|public_ip|vnic_attachment)"/, f.name);
    assert.doesNotMatch(code(f.text), /^\s*import\s*\{/m, `${f.name}: the server is not imported`);
  }
  const variables = fs.readFileSync(path.join(START_DIR, 'variables.tf'), 'utf8');
  for (const v of ['tenancy_ocid', 'server_ocid', 'budget_alert_recipients', 'quota_statements']) {
    const d = new RegExp(`variable "${v}"\\s*\\{([^]*?)\\n\\}`).exec(variables)?.[1];
    assert.ok(d, `${v} is declared`);
    assert.doesNotMatch(d, /^\s*default\s*=/m, `${v}: no default`);
  }
  assert.match(variables, /variable "server_ocid"[^]*?ocid1\\\\\.instance\\\\\./);
  const [group] = resources('oci_identity_dynamic_group');
  assert.match(group.body, /instance\.id = '\$\{var\.server_ocid\}'/);
  for (const k of ['server_ocid', 'tenancy_ocid', 'budget_alert_recipients']) assert.ok(!(k in envVars.production), `${k} is not in tfvars`);
  assert.match(fs.readFileSync(path.join(START_DIR, 'env/secrets.tfvars.example'), 'utf8'), /server_ocid\s*=\s*"<[^"]*>"/, 'placeholders only');
});

test('Q-064 / CICD-04: the IaC compartment is never the tenancy root and cannot be destroyed by a plan', () => {
  const variables = fs.readFileSync(path.join(START_DIR, 'variables.tf'), 'utf8');
  assert.match(variables, /variable "compartment_ocid"[^]*?ocid1\\\\\.compartment\\\\\./);
  const [c] = resources('oci_identity_compartment');
  assert.match(c.body, /enable_delete\s*=\s*false/);
  assert.match(c.body, /lifecycle\s*\{[^}]*prevent_destroy\s*=\s*true/s);
});

test('Q-064 «в»: the budget (1 EUR, alerts at 50 % and 100 % of the forecast) and the always-free quota are in code', () => {
  assert.equal(envVars.production.budget_amount, 1);
  const [budget] = resources('oci_budget_budget');
  assert.match(budget.body, /amount\s*=\s*var\.budget_amount/);
  assert.match(budget.body, /reset_period\s*=\s*"MONTHLY"/);
  const [rule] = resources('oci_budget_alert_rule');
  assert.match(rule.body, /toset\(\["50", "100"\]\)/);
  assert.match(rule.body, /type\s*=\s*"FORECAST"/);
  assert.match(rule.body, /recipients\s*=\s*var\.budget_alert_recipients/);
  const [quota] = resources('oci_limits_quota');
  assert.match(quota.body, /name\s*=\s*"willowsum-always-free-only"/);
  assert.match(quota.body, /statements\s*=\s*var\.quota_statements/);
  for (const r of [budget, quota]) assert.match(r.body, /lifecycle\s*\{[^}]*prevent_destroy\s*=\s*true/s, r.labels[1]);
});

test('Q-064 «в»: the quota statements stay inside Always Free and do not block the vault, keys or Object Storage', () => {
  const st = envVars.production.quota_statements;
  assert.ok(Array.isArray(st) && st.length > 0, 'quota statements are set');
  for (const s of st) assert.doesNotMatch(s, /vault|kms|key|object-storage|objectstorage/i, s);
  const num = (re) => Number(new RegExp(`${re}\\s+to\\s+(\\d+)`).exec(st.join('\n'))?.[1] ?? Infinity);
  assert.ok(num('standard-a1-core-count') <= 4);
  assert.ok(num('standard-a1-memory-count') <= 24);
  assert.ok(num('total-storage-gb') <= 200);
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

test('NFR-16 / CICD-07 FR2: the server can add and read copies but cannot delete them', () => {
  const [policy] = resources('oci_identity_policy').filter((p) => p.labels[1] === 'server');
  const statements = [...policy.body.matchAll(/^\s*"(Allow [^\n]*)",?$/gm)].map((m) => m[1]);
  const backup = statements.filter((s) => /backups\.name|secrets_backup\.name/.test(s));
  assert.equal(backup.length, 1);
  assert.match(backup[0], /request\.permission = 'OBJECT_CREATE'/);
  assert.doesNotMatch(backup[0], /OBJECT_DELETE|OBJECT_OVERWRITE/);
  for (const s of statements) assert.match(s, / where /, `scoped: ${s.slice(0, 60)}`);
  for (const s of statements) assert.doesNotMatch(s, /\bin tenancy\b/, 'never tenancy-wide');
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
