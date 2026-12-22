// NFR-16@cloud FR 9, ADR-0013 (#2166): the bucket of the live erasure log, the server's right on it
// (add, list, read; nothing else) and the delivery with its settings in api.env. Static rules and the delivery harness;
// nothing reaches a cloud. Synthetic values only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { OWNER_DIR, START_DIR, code, resources } from '../lib/hcl.mjs';
import { release } from '../lib/release-harness.mjs';

const start = (rel) => fs.readFileSync(path.join(START_DIR, rel), 'utf8');
const owner = (rel) => fs.readFileSync(path.join(OWNER_DIR, rel), 'utf8');
const bucket = () => resources('oci_objectstorage_bucket').find((r) => r.labels[1] === 'erasure_log');
const serverPolicy = () => resources('oci_identity_policy', OWNER_DIR).find((r) => r.labels[1] === 'server').body;

test('NFR-16@cloud FR 9: the erasure log has its own private bucket, encrypted with the storage key, no versions, never destroyed by a plan', () => {
  const b = bucket();
  assert.ok(b, 'oci_objectstorage_bucket.erasure_log exists');
  assert.match(b.body, /name\s*=\s*"\$\{local\.name\}-erasure-log"/);
  assert.match(b.body, /access_type\s*=\s*"NoPublicAccess"/);
  assert.match(b.body, /kms_key_id\s*=\s*oci_kms_key\.storage\.id/);
  assert.match(b.body, /versioning\s*=\s*"Disabled"/);
  assert.match(b.body, /count\s*=\s*var\.owner_iam_applied \? 1 : 0/, 'the storage key needs the owner policy, like the files bucket');
  assert.match(b.body, /lifecycle\s*\{[^}]*prevent_destroy\s*=\s*true/s);
});

test('NFR-16@cloud FR 9: a record cannot be deleted or changed for 34 days (the retention rule, not locked), and nothing expires it', () => {
  const b = bucket();
  assert.match(b.body, /retention_rules\s*\{\s*display_name\s*=\s*"keep-\$\{local\.copy_keep_days\}-days"\s*duration\s*\{\s*time_amount\s*=\s*local\.copy_keep_days\s*time_unit\s*=\s*"DAYS"/);
  assert.doesNotMatch(b.body, /time_rule_locked/);
  const lifecycles = resources('oci_objectstorage_object_lifecycle_policy').map((p) => p.body).join('\n');
  assert.doesNotMatch(lifecycles, /erasure_log/);
  const [second] = resources('oci_objectstorage_object_lifecycle_policy').filter((p) => p.labels[1] === 'copies_second_region');
  assert.match(second.body, /for_each\s*=\s*var\.owner_iam_applied \? setsubtract\(local\.second_region_copies, \["erasure-log"\]\) : toset\(\[\]\)/, 'the Frankfurt copy of the log is not expired either');
});

test('NFR-16@cloud FR 9: the Frankfurt copy of the log comes with the copies only, behind backup_region_enabled, and both names are outputs', () => {
  assert.match(start('storage.tf'), /second_region_copies\s*=\s*var\.backup_region_enabled \? toset\(\["backups", "secrets-backup", "erasure-log"\]\) : toset\(\[\]\)/);
  const outputs = start('outputs.tf');
  assert.match(outputs, /erasure_log\s*=\s*one\(oci_objectstorage_bucket\.erasure_log\[\*\]\.name\)/);
  assert.match(outputs, /erasure_log_second_region\s*=\s*try\(oci_objectstorage_bucket\.copies_second_region\["erasure-log"\]\.name, null\)/);
  assert.match(owner('locals.tf'), /bucket_erasure_log\s*=\s*"\$\{local\.name\}-erasure-log"/);
  assert.match(owner('locals.tf'), /bucket_erasure_log_second_region\s*=\s*"\$\{local\.name\}-erasure-log-second-region"/);
});

test('NFR-16@cloud FR 9: the server may only add, list and read the log, in Madrid and (behind the switch) in the second region; no other statement names it', () => {
  const [always, gated] = serverPolicy().split(/\], var\.backup_region_enabled \? \[/);
  for (const [part, local] of [[always, 'bucket_erasure_log'], [gated, 'bucket_erasure_log_second_region']]) {
    const named = [...part.matchAll(/^\s*"(Allow [^\n]*)",?$/gm)].map((m) => m[1]).filter((s) => /erasure_log/.test(s));
    assert.equal(named.length, 1, local);
    assert.equal(
      named[0],
      `Allow \${local.server_group} to manage objects in \${local.compartment} where all {target.bucket.name = '\${local.${local}}', any {request.permission = 'OBJECT_CREATE', request.permission = 'OBJECT_INSPECT', request.permission = 'OBJECT_READ'}}`,
    );
  }
  // Only the files bucket, which keeps versions, has them (#2257, sec2257-files-bucket.test.mjs).
  const others = code(owner('access.tf')).split('\n').filter((l) => !l.includes('${local.bucket_files}'));
  assert.doesNotMatch(others.join('\n'), /OBJECT_DELETE|OBJECT_OVERWRITE/);
});

// The lines of docs for api.env, with synthetic values.
const LOG_LINES = ['NAMESPACE=synthetic-ns', 'BUCKET=willowsum-production-erasure-log', 'REGION=eu-madrid-3', 'COPY_BUCKET=willowsum-production-erasure-log-second-region', 'COPY_REGION=eu-frankfurt-1']
  .map((l) => `WS_ERASURE_LOG_${l}`).join('\n');

test('#2166: the delivery accepts the erasure log lines of api.env', () => {
  const r = release({ files: { 'api.env': `${LOG_LINES}\n` } });
  assert.equal(r.status, 0, r.stderr + r.log);
  assert.doesNotMatch(r.log, /refused/);
});

test('#2166: without worker.env the warning says to create it only once the log is set in api.env, else not to add it yet', () => {
  const set = release({ files: { 'api.env': `${LOG_LINES}\n` } });
  assert.match(set.stderr, /^WARNING: no WS_ERASURE_ADMIN_URL in \S+: the worker runs no «clear all data»; the erasure log is set in api\.env: create worker\.env once the release has the live log adapter /m);
  for (const text of ['WS_DB_NAME=willowsum\n', 'WS_ERASURE_LOG_BUCKET=\n']) {
    const unset = release({ files: { 'api.env': text } });
    assert.equal(unset.status, 0, unset.stderr + unset.log);
    assert.match(unset.stderr, /set the erasure log in api\.env first, do not add worker\.env before/, JSON.stringify(text));
    assert.doesNotMatch(unset.stderr, /#2166/);
  }
});
