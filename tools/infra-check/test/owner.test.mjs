// C2b (CICD-07 FR1, CICD-12): the second OpenTofu root, infra/start-owner. It holds IAM, the budget and the quota,
// is applied by the owner locally and is never touched by CI. Static rules: nothing here runs against the cloud.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { OWNER_DIR, REPO_ROOT, START_DIR, allBlocks, code, resources, tfFiles, tfvars } from '../lib/hcl.mjs';

const read = (rel) => fs.readFileSync(path.join(OWNER_DIR, rel), 'utf8');
const readStart = (rel) => fs.readFileSync(path.join(START_DIR, rel), 'utf8');
const readRepo = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const vars = tfvars(path.join(OWNER_DIR, 'env/production.tfvars'));
const own = (type) => resources(type, OWNER_DIR);
const statementsOf = (name) => {
  const p = own('oci_identity_policy').find((x) => x.labels[1] === name);
  assert.ok(p, `policy ${name} exists`);
  return [...p.body.matchAll(/^\s*"(Allow [^\n]*)",?$/gm)].map((m) => m[1]);
};

test('C2b: the owner root is a sibling folder, so no CI path, fmt run or tofu -chdir of the pipeline reaches it', () => {
  assert.ok(fs.existsSync(path.join(OWNER_DIR, 'versions.tf')));
  assert.ok(!OWNER_DIR.startsWith(START_DIR + path.sep), 'not nested in infra/start');
  const wf = readRepo('.github/workflows/infra.yml');
  const script = readStart('ci/tofu-run.sh');
  assert.doesNotMatch(code(wf), /start-owner|infra\/owner/, 'infra.yml never names the owner root');
  assert.doesNotMatch(code(script), /start-owner|infra\/owner/, 'tofu-run.sh never names the owner root');
  const paths = /^ {4}paths:\n((?: {6}- .*\n)+)/m.exec(wf)?.[1] ?? '';
  for (const line of paths.trim().split('\n')) {
    assert.ok(!'infra/start-owner/x.tf'.startsWith(line.replace(/^\s*- "/, '').replace(/\*\*"$/, '')), `a change in the owner root must not start the pipeline: ${line}`);
  }
  assert.match(script, /tofu -chdir="\$start_dir"/);
  assert.match(script, /start_dir="\$\(cd "\$\(dirname "\$0"\)\/\.\." && pwd\)"/, 'the pipeline runs the folder the script lives in: infra/start');
});

test('C2b: CI gets no more rights and no new secret: the same two secrets, no variable for the owner root', () => {
  const wf = readRepo('.github/workflows/infra.yml');
  const secrets = [...new Set([...wf.matchAll(/secrets\.([A-Z0-9_]+)/g)].map((m) => m[1]))].sort();
  assert.deepEqual(secrets, ['OCI_EXCHANGE_CLIENT_SECRET', 'OCI_STATE_SECRET_KEY']);
  assert.doesNotMatch(code(wf), /OCI_(SERVER_OCID|BUDGET_ALERT_RECIPIENTS|OWNER)/);
  assert.equal([...wf.matchAll(/id-token: write/g)].length, 2, 'id-token only in plan and apply');
});

test('C2b + C3 + C5c: the owner root holds exactly the IAM, the budget, the quota that were in infra/start, the reserved address, the registry repository and its push policy, the delivery bucket and policy, the drill policy and the read of the one server for the drill', () => {
  const types = allBlocks(OWNER_DIR).filter((b) => b.kind === 'resource').map((b) => b.labels.join('.')).sort();
  assert.deepEqual(types, [
    'oci_artifacts_container_repository.api',
    'oci_budget_alert_rule.rules',
    'oci_budget_budget.monthly',
    'oci_core_public_ip.server',
    'oci_identity_dynamic_group.server',
    'oci_identity_group.files_app',
    'oci_identity_policy.delivery',
    'oci_identity_policy.drill',
    'oci_identity_policy.files_app',
    'oci_identity_policy.registry_push',
    'oci_identity_policy.run_command_target',
    'oci_identity_policy.server',
    'oci_identity_policy.services',
    'oci_identity_user.files_app',
    'oci_identity_user_capabilities_management.files_app',
    'oci_identity_user_group_membership.files_app',
    'oci_limits_quota.always_free_only',
    'oci_objectstorage_bucket.delivery',
    'oci_objectstorage_object_lifecycle_policy.delivery',
  ]);
  const data = allBlocks(OWNER_DIR).filter((b) => b.kind === 'data').map((b) => b.labels.join('.')).sort();
  assert.deepEqual(data, ['oci_core_private_ips.server', 'oci_core_vnic_attachments.server', 'oci_objectstorage_namespace.main'], 'only the read-only lookups of the server\'s own address (C3) and of the Object Storage namespace (delivery bucket); nothing from the CI state');
  assert.ok(!/terraform_remote_state/.test(tfFiles(OWNER_DIR).map((f) => code(f.text)).join('\n')), 'the CI state is never read');
});

test('C2b: own bucket, own state key, same region; the owner state is encrypted with a passphrase CI does not read', () => {
  const be = read('env/backend.s3.tfbackend.example');
  const startBe = readStart('env/backend.s3.tfbackend.example');
  const v = (t, k) => new RegExp(`^${k}\\s*=\\s*"([^"]*)"`, 'm').exec(t)?.[1];
  assert.equal(v(be, 'region'), v(startBe, 'region'), 'region');
  assert.notEqual(v(be, 'bucket'), v(startBe, 'bucket'), 'a separate bucket');
  assert.equal(v(be, 'bucket'), 'willowsum-tofu-state-owner');
  assert.equal(v(be, 'region'), 'eu-madrid-3');
  assert.equal(v(be, 'key'), 'owner/<environment>.tfstate');
  assert.notEqual(v(be, 'key'), v(startBe, 'key'));
  assert.equal(/endpoints\s*=\s*(\{[^}]*\})/.exec(be)?.[1], /endpoints\s*=\s*(\{[^}]*\})/.exec(startBe)?.[1], 'same endpoint');
  assert.doesNotMatch(code(be), /access_key|secret_key|token/i, 'no credentials in the backend file');
  const versions = read('versions.tf');
  assert.match(versions, /backend "s3" \{\}/);
  assert.match(versions, /state\s*\{\s*method\s*=\s*method\.aes_gcm\.state\s*enforced\s*=\s*true/);
  assert.match(versions, /plan\s*\{\s*method\s*=\s*method\.aes_gcm\.state\s*enforced\s*=\s*true/);
  assert.match(read('variables.tf'), /variable "state_passphrase"[^]*?sensitive\s*=\s*true/);
  assert.doesNotMatch(code(readStart('ci/tofu-run.sh')), /owner/i, 'the pipeline script does not touch the owner state or passphrase');
});

test('C2b: same pins as infra/start: OpenTofu, the provider and its lock file', () => {
  for (const f of ['versions.tf']) {
    const own = read(f);
    assert.match(own, /required_version\s*=\s*"= 1\.13\.2"/);
    assert.match(own, /source\s*=\s*"oracle\/oci"\s*\n\s*version\s*=\s*"= 9\.11\.0"/);
  }
  assert.equal(read('.terraform.lock.hcl'), readStart('.terraform.lock.hcl'), 'one provider version, one set of hashes');
  assert.match(read('providers.tf'), /provider "oci"\s*\{\s*region\s*=\s*var\.region\s*\}/, 'the owner\'s own CLI profile, no credentials in code');
  assert.equal(allBlocks(OWNER_DIR).filter((b) => b.kind === 'provider').length, 1);
});

test('C2b: the owner root takes what it needs from infra/start by variable, not by reading the CI state', () => {
  const variables = read('variables.tf');
  for (const [v, re] of [['master_key_id', 'key'], ['storage_key_id', 'key'], ['server_ocid', 'instance'], ['tenancy_ocid', 'tenancy']]) {
    const d = new RegExp(`variable "${v}"\\s*\\{([^]*?)\\n\\}`).exec(variables)?.[1];
    assert.ok(d, `${v} is declared`);
    assert.doesNotMatch(d, /^\s*default\s*=/m, `${v}: no default`);
    assert.ok(d.includes(`^ocid1\\\\.${re}\\\\.`), `${v}: validated as ${re} OCID`);
  }
  assert.match(readStart('outputs.tf'), /output "master_key_id"/);
  assert.match(readStart('outputs.tf'), /output "storage_key_id"/);
  for (const k of ['server_ocid', 'tenancy_ocid', 'budget_alert_recipients', 'master_key_id', 'storage_key_id', 'state_passphrase']) assert.ok(!(k in vars), `${k} is not in tfvars`);
  // The bucket names the policies use are the ones infra/start makes.
  const locals = read('locals.tf');
  assert.match(locals, /bucket_files\s*=\s*"\$\{local\.name\}-files"/);
  assert.match(locals, /bucket_backups\s*=\s*"\$\{local\.name\}-backups"/);
  assert.match(locals, /bucket_secrets_backup\s*=\s*"\$\{local\.name\}-secrets-backup"/);
  const storage = readStart('storage.tf');
  assert.match(storage, /name\s*=\s*"\$\{local\.name\}-files"/);
  assert.match(storage, /name\s*=\s*"\$\{local\.name\}-backups"/);
  assert.match(storage, /name\s*=\s*"\$\{local\.name\}-secrets-backup"/);
  assert.match(readStart('compartment.tf'), /name = "willowsum-\$\{var\.environment\}"/);
  assert.match(read('locals.tf'), /name\s*=\s*"willowsum-\$\{var\.environment\}"/, 'the same prefix as infra/start');
});

test('C2b: the compartment and region are the same as in infra/start; the compartment is never the root', () => {
  const startVars = tfvars(path.join(START_DIR, 'env/production.tfvars'));
  for (const k of ['environment', 'region', 'compartment_ocid']) assert.equal(vars[k], startVars[k], k);
  assert.match(read('variables.tf'), /variable "compartment_ocid"[^]*?ocid1\\\\\.compartment\\\\\./);
  assert.equal(vars.region, 'eu-madrid-3');
  for (const b of allBlocks(OWNER_DIR)) {
    const m = /^\s*compartment_id\s*=\s*(\S+)/m.exec(b.body);
    if (!m || b.kind !== 'resource') continue;
    const tenancyLevel = ['oci_identity_dynamic_group', 'oci_identity_user', 'oci_identity_group', 'oci_budget_budget', 'oci_limits_quota'].includes(b.labels[0]);
    // One exception (CICD-12@cloud FR 12): the read of the server must sit where the server is, the root by default.
    const expected = b.labels.join('.') === 'oci_identity_policy.run_command_target' ? 'local.server_compartment_id' : tenancyLevel ? 'var.tenancy_ocid' : 'local.compartment_id';
    assert.equal(m[1], expected, b.labels.join('.'));
  }
});

test('Q-064 «в»: the budget (1 EUR, three alert rules as in the console) and the always-free quota are in code', () => {
  assert.equal(vars.budget_amount, 1);
  const [budget] = own('oci_budget_budget');
  assert.match(budget.body, /amount\s*=\s*var\.budget_amount/);
  assert.match(budget.body, /reset_period\s*=\s*"MONTHLY"/);
  assert.match(budget.body, /processing_period_type\s*=\s*"MONTH"/);
  assert.match(budget.body, /budget_processing_period_start_offset\s*=\s*1\b/);
  const [rule] = own('oci_budget_alert_rule');
  assert.match(rule.body, /for_each\s*=\s*local\.budget_alert_rules/);
  assert.match(rule.body, /recipients\s*=\s*var\.budget_alert_recipients/);
  const rules = read('limits.tf');
  for (const [name, type, threshold] of [['alertrule20261210134740', 'ACTUAL', 1], ['alertrule20261106133149', 'FORECAST', 100], ['alertrule20261106133111', 'FORECAST', 50]]) {
    assert.match(rules, new RegExp(`display_name\\s*=\\s*"${name}"\\s*type\\s*=\\s*"${type}"\\s*threshold\\s*=\\s*${threshold}\\b`), name);
  }
  assert.equal([...rules.matchAll(/display_name\s*=\s*"alertrule/g)].length, 3);
  const [quota] = own('oci_limits_quota');
  assert.match(quota.body, /name\s*=\s*"willowsum-always-free-only"/);
  assert.match(quota.body, /statements\s*=\s*var\.quota_statements/);
  for (const r of [budget, quota]) assert.match(r.body, /lifecycle\s*\{[^}]*prevent_destroy\s*=\s*true/s, r.labels[1]);
  for (const r of [budget, rule, quota]) assert.match(r.body, /ignore_changes\s*=\s*\[defined_tags\]/, r.labels[1]);
  const variables = read('variables.tf');
  for (const v of ['budget_alert_recipients', 'quota_statements', 'budget_amount']) {
    const d = new RegExp(`variable "${v}"\\s*\\{([^]*?)\\n\\}`).exec(variables)?.[1];
    assert.ok(d, `${v} is declared`);
    assert.doesNotMatch(d, /^\s*default\s*=/m, `${v}: no default`);
  }
});

test('Q-064 «в»: the quota statements stay inside Always Free and do not block the vault, keys or Object Storage', () => {
  const st = vars.quota_statements;
  assert.ok(Array.isArray(st) && st.length > 0, 'quota statements are set');
  for (const s of st) assert.doesNotMatch(s, /vault|kms|key|object-storage|objectstorage/i, s);
  assert.equal(st.length, 9, 'the nine statements of the real quota');
  const num = (re) => Number(new RegExp(`${re}\\s+to\\s+(\\d+)`).exec(st.join('\n'))?.[1] ?? Infinity);
  assert.ok(num('standard-a1-core-count') <= 4);
  assert.ok(num('standard-a1-memory-count') <= 24);
  assert.ok(num('total-storage-gb') <= 200);
});

test('Q-064 «в»: the owner root does not manage or import the manual server, and adds no network or SSH rule (C3: only the reserved public IP)', () => {
  for (const f of tfFiles(OWNER_DIR)) {
    assert.doesNotMatch(code(f.text), /resource\s+"oci_core_(?!public_ip")/, f.name);
    assert.doesNotMatch(code(f.text), /^\s*import\s*\{/m, `${f.name}: nothing is imported by code (the owner imports by hand)`);
    assert.doesNotMatch(code(f.text), /ssh_authorized_keys/, f.name);
  }
  const [group] = own('oci_identity_dynamic_group');
  assert.match(group.body, /instance\.id = '\$\{var\.server_ocid\}'/);
});

test('NFR-16 / CICD-07 FR2: the server can add and read copies but cannot delete them', () => {
  const statements = statementsOf('server');
  const backup = statements.filter((s) => /bucket_backups|bucket_secrets_backup/.test(s));
  assert.equal(backup.length, 2, 'Madrid and the second region (behind its switch)');
  for (const b of backup) {
    assert.match(b, /request\.permission = 'OBJECT_CREATE'/);
    assert.doesNotMatch(b, /OBJECT_DELETE|OBJECT_OVERWRITE/);
  }
  for (const s of statements) assert.match(s, / where /, `scoped: ${s.slice(0, 60)}`);
  for (const s of statements) assert.doesNotMatch(s, /\bin tenancy\b/, 'never tenancy-wide');
});

test('CICD-07 FR1: every owner resource is tagged, except policies and lifecycle-free kinds that cannot be', () => {
  // The imported cost guards mirror the console exactly (no freeform tags, import without a diff; lead decision
  // 2026-12-10): they are excluded until a later change tags them.
  const imported = ['oci_budget_budget', 'oci_budget_alert_rule', 'oci_limits_quota'];
  // A membership and a user's capabilities are links between objects, a lifecycle policy a setting of a bucket: OCI has no tags on them.
  const untaggable = ['oci_identity_user_group_membership', 'oci_identity_user_capabilities_management', 'oci_objectstorage_object_lifecycle_policy'];
  for (const r of allBlocks(OWNER_DIR).filter((b) => b.kind === 'resource')) {
    if (untaggable.includes(r.labels[0])) continue;
    if (imported.includes(r.labels[0])) assert.doesNotMatch(r.body, /freeform_tags/, `${r.labels.join('.')}: mirrors the console`);
    else assert.match(r.body, /freeform_tags\s*=\s*local\.tags/, r.labels.join('.'));
  }
  assert.match(read('locals.tf'), /"willowsum-managed-by" = "opentofu"/);
});

test('CICD-12 FR1: no credentials, tenancy identifiers or OCIDs in the owner root code', () => {
  const files = [...tfFiles(OWNER_DIR), { name: 'production.tfvars', text: read('env/production.tfvars') }];
  for (const f of files) {
    const body = code(f.text).replace(/^compartment_ocid\s*=\s*"ocid1\.compartment\.oc1\.\.[a-z0-9]+"$/m, '');
    assert.doesNotMatch(body, /ocid1\.[a-z]+\.oc1\./, `${f.name}: no hard-coded OCID`);
    assert.doesNotMatch(body, /(private_key|fingerprint|user_ocid|(?<!can_use_console_)password)\s*=/i, `${f.name}: no credentials`);
    assert.doesNotMatch(body, /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z0-9.-]+/, `${f.name}: no e-mail address`);
  }
});

test('C2b: the owner root README names the order, the import and the plan, and says nothing is applied yet', () => {
  const guide = read('README.md');
  for (const re of [/tofu import/, /tofu plan/, /tofu apply/, /owner_iam_applied/, /production\.s3\.tfbackend/, /master_key_id/, /storage_key_id/, /Nothing is applied yet/, /owner-infra-apply\.md/]) {
    assert.match(guide, re);
  }
  assert.match(fs.readFileSync(path.join(REPO_ROOT, 'infra/README.md'), 'utf8'), /start-owner/);
  assert.equal(spawnSync('git', ['check-ignore', '-q', '--no-index', 'infra/start-owner/env/production.s3.tfbackend'], { cwd: REPO_ROOT }).status, 0);
});

test('C2b: CI checks both roots statically: fmt, init without a backend and validate', () => {
  const wf = readRepo('.github/workflows/pr-checks.yml');
  const infra = /^ {2}infra:\n([^]*?)(?=^ {2}[a-z0-9-]+:\n|(?![^]))/m.exec(wf)?.[1] ?? '';
  assert.match(infra, /for root in infra\/start infra\/start-owner(?: infra\/edge)?; do\s*\n\s*tofu fmt -check -recursive -diff "\$root"/);
  assert.match(infra, /for root in infra\/start infra\/start-owner(?: infra\/edge)?; do\s*\n\s*tofu -chdir="\$root" init -backend=false -input=false -lockfile=readonly\s*\n\s*tofu -chdir="\$root" validate/);
  assert.doesNotMatch(infra, /secrets\.|id-token|environment:|OCI_|tofu[^\n]*(plan|apply)/, 'static only: no secrets, no plan');
});

// Security review #1418: path filters are globs, not prefixes; a wildcard filter must not reach the owner root either.
test('C2b: no path filter of infra.yml matches a file of the owner root, wildcards included', () => {
  const wf = readRepo('.github/workflows/infra.yml');
  const paths = /^ {4}paths:\n((?: {6}- .*\n)+)/m.exec(wf)?.[1] ?? '';
  assert.ok(paths.trim(), 'infra.yml has a paths filter');
  const globToRe = (g) =>
    new RegExp(
      `^${g
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*\*/g, '\u0000')
        .replace(/\*/g, '[^/]*')
        .replace(/\?/g, '[^/]')
        .replace(/\u0000/g, '.*')}$`,
    );
  for (const line of paths.trim().split('\n')) {
    const glob = line.replace(/^\s*- "?/, '').replace(/"?\s*$/, '');
    if (glob.startsWith('!')) continue;
    for (const f of ['infra/start-owner/access.tf', 'infra/start-owner/env/production.tfvars']) {
      assert.doesNotMatch(f, globToRe(glob), `a change in the owner root must not start the pipeline: ${glob}`);
    }
  }
});

test('C2b: the alert e-mail of the owner root is sensitive (never printed by plan)', () => {
  assert.match(read('variables.tf'), /variable "budget_alert_recipients"\s*\{[^}]*?sensitive\s*=\s*true/);
});

// Owner decision 2026-12-10 (1a): the owner state lives in its own bucket that no CI principal can reach.
test('C2b: the owner state is in its own bucket; the CI root, pipeline and CI policy text never reference it', () => {
  const be = read('env/backend.s3.tfbackend.example');
  assert.match(be, /^bucket\s*=\s*"willowsum-tofu-state-owner"/m);
  const ci = [
    ...tfFiles(START_DIR).map((f) => code(f.text)),
    readRepo('.github/workflows/infra.yml'),
    readStart('ci/tofu-run.sh'),
    readStart('env/backend.s3.tfbackend.example'),
    readStart('env/production.tfvars'),
  ].join('\n');
  assert.doesNotMatch(ci, /tofu-state-owner|state-owner/, 'the CI root never names the owner bucket or user');
  assert.match(readStart('env/backend.s3.tfbackend.example'), /^bucket\s*=\s*"willowsum-tofu-state"/m);
  assert.doesNotMatch(readStart('env/backend.s3.tfbackend.example'), /state-owner/);
  // The owner root does not create the bucket (nor does CI): the owner makes it by hand before the first apply.
  assert.ok(!own('oci_objectstorage_bucket').some((r) => /state/.test(r.labels[1])), 'no state bucket resource in the owner root');
  assert.ok(!resources('oci_objectstorage_bucket', START_DIR).some((r) => /state/.test(r.labels[1])), 'no state bucket resource in the CI root');
});
