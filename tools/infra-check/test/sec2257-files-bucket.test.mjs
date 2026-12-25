// #2257: the files bucket is versioned, so a compromised server must not be able to remove old versions of users' files
// or change the bucket. Static rules over infra/start-owner: nothing here runs against the cloud.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OWNER_DIR, START_DIR, code, resources, tfFiles } from '../lib/hcl.mjs';

// Oracle «Details for Object Storage»: what files-sync (list, read) and files-restore (list, add) need. The application
// overwrites and deletes with its S3 key, not with the server's identity.
const ALLOWED = ['OBJECT_CREATE', 'OBJECT_INSPECT', 'OBJECT_READ'];

const text = tfFiles(OWNER_DIR).map((f) => code(f.text)).join('\n');
// Every policy statement of the owner root whose subject is the server's dynamic group, in whatever policy.
const serverStatements = [...text.matchAll(/"Allow \$\{local\.server_group\} [^\n]*"/g)].map((m) => m[0].slice(1, -1));

test('#2257: the one statement of the server on the files bucket is narrowed to add, list and read', () => {
  const files = serverStatements.filter((s) => s.includes('${local.bucket_files}'));
  assert.equal(files.length, 1, 'exactly one statement about the files bucket');
  const m = /^Allow \$\{local\.server_group\} to manage objects in \$\{local\.compartment\} where all \{target\.bucket\.name = '\$\{local\.bucket_files\}', any \{([^{}]*)\}\}$/.exec(files[0]);
  assert.ok(m, `the statement carries the bucket and a permission condition: ${files[0]}`);
  const permissions = m[1].split(', ').map((p) => /^request\.permission = '([A-Z_]+)'$/.exec(p)?.[1] ?? p);
  assert.deepEqual(permissions.sort(), ALLOWED, 'no overwrite, delete or version delete, no bucket, retention or pre-authenticated request permission');
});

test('#2257: no other statement of the server reaches the files bucket around the condition', () => {
  assert.ok(serverStatements.length > 0, 'statements are found');
  assert.doesNotMatch(text, /(?:OBJECT_VERSION_DELETE|BUCKET_[A-Z]+|PAR_MANAGE|RETENTION_RULE_[A-Z]+)/, 'nobody in the owner root is granted these');
  for (const s of serverStatements) {
    assert.doesNotMatch(s, /\b(object-family|buckets|all-resources)\b/, `no wider resource type: ${s}`);
    if (!/\bobjects\b/.test(s)) continue;
    // An objects statement names its buckets and its permissions; without either it would cover the files bucket whole.
    assert.match(s, /target\.bucket\.name = '\$\{local\.bucket_[a-z_]+\}'/, `names its bucket: ${s}`);
    assert.match(s, /any \{request\.permission = 'OBJECT_[A-Z_]+'/, `limits its permissions: ${s}`);
    assert.doesNotMatch(s, /!=/, `no negated condition: ${s}`);
  }
});

test('#2257: the files bucket keeps versions, so an overwrite or delete by the application leaves the old one', () => {
  const [bucket] = resources('oci_objectstorage_bucket', START_DIR).filter((b) => b.labels[1] === 'files');
  assert.match(bucket.body, /versioning\s*=\s*"Enabled"/);
});
