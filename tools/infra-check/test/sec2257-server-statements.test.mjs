// #2257, security review: the rules of sec2257-files-bucket.test.mjs see only statements written exactly as
// "Allow ${local.server_group} …". Here every policy statement of the owner root is read, whatever its spacing, letter
// case, file or way of naming the group; an unknown form fails. Static rules: nothing here runs against the cloud.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { OWNER_DIR, START_DIR, code, resources, tfFiles } from '../lib/hcl.mjs';

const FILES = '${local.bucket_files}';
const ADD_READ = ['OBJECT_CREATE', 'OBJECT_INSPECT', 'OBJECT_READ'];
const FILES_MAX = [...ADD_READ, 'OBJECT_DELETE', 'OBJECT_OVERWRITE'];

const text = tfFiles(OWNER_DIR).map((f) => code(f.text)).join('\n');
const STRING = /"((?:\\.|[^"\\\n])*)"/g;
const statements = [...text.matchAll(STRING)]
  .map((m) => m[1].trim().replace(/\s+/g, ' '))
  .filter((s) => /^(allow|endorse|admit|define|deny) /i.test(s));
const subjectOf = (s) => /^Allow (.+?) to [a-z]+ /.exec(s)?.[1];
const server = statements.filter((s) => subjectOf(s) === '${local.server_group}');

test('#2257: every statement of the owner root has a known subject, so no other name of the server goes unseen', () => {
  assert.ok(server.length > 0, 'statements are found');
  const known = /^(\$\{local\.server_group\}|service (blockstorage, )?objectstorage-\$\{var\.(backup_)?region\}|group \$\{var\.(registry_push|delivery|drill)_group\}|group \$\{oci_identity_group\.files_app\.name\})$/;
  for (const s of statements) assert.match(subjectOf(s) ?? '', known, `unknown subject or form: ${s}`);
  assert.equal(resources('oci_identity_dynamic_group', OWNER_DIR).length, 1, 'the server is in one dynamic group');
});

test('#2257: policies are plain lists of literal statements: no .tf.json, heredoc or statement from elsewhere', () => {
  assert.deepEqual(fs.readdirSync(OWNER_DIR).filter((n) => n.endsWith('.tf.json')), [], 'the static rules read .tf only');
  assert.doesNotMatch(text, /<<-?\s*[A-Za-z_]/, 'no heredoc');
  for (const p of resources('oci_identity_policy', OWNER_DIR)) {
    const rest = code(p.body).replace(STRING, '').replace(/\s+/g, '');
    // The one other form: a literal list per group, empty while the group is not named (CICD-12@cloud FR 12).
    const perGroup = 'statements=concat(var.delivery_group==?[]:[,],var.drill_group==?[]:[,],)';
    if (p.labels[1] === 'run_command_target') assert.ok(rest.endsWith(perGroup), `${p.labels[1]}: literal statements`);
    else assert.match(rest, /statements=(\[,*\]|concat\(\[,*\],var\.backup_region_enabled\?\[,*\]:\[\]\))(?=$|lifecycle\{)/, `${p.labels[1]}: literal statements`);
  }
});

test('#2257: each server statement on objects is «all {bucket, any {permissions}}», with at most the current-object permissions on the files bucket', () => {
  let files = 0;
  for (const s of server) {
    const type = /^Allow \$\{local\.server_group\} to [a-z]+ (\S+) in /.exec(s)?.[1];
    assert.ok(['keys', 'objects', 'repos', 'instance-agent-command-execution-family'].includes(type), `resource type: ${s}`);
    if (type !== 'objects') continue;
    const bucket = String.raw`target\.bucket\.name = '\$\{local\.bucket_[a-z_]+\}'`;
    const m = new RegExp(String.raw`^Allow \$\{local\.server_group\} to manage objects in \$\{local\.compartment\} where all \{(${bucket}|any \{${bucket}(?:, ${bucket})*\}), any \{([^{}]*)\}\}$`).exec(s);
    assert.ok(m, `bucket and permissions, joined by «all»: ${s}`);
    const permissions = m[2].split(', ').map((p) => /^request\.permission = '([A-Z_]+)'$/.exec(p)?.[1] ?? p);
    const onFiles = s.includes(FILES);
    if (onFiles) files += 1;
    if (onFiles) assert.equal(m[1], `target.bucket.name = '${FILES}'`, 'the files bucket has a statement of its own');
    for (const p of permissions) assert.ok((onFiles ? FILES_MAX : ADD_READ).includes(p), `${p} is not allowed: ${s}`);
  }
  assert.equal(files, 1, 'one statement on the files bucket');
});

test('#2257: only the local bucket_files names the files bucket', () => {
  const locals = code(fs.readFileSync(`${OWNER_DIR}/locals.tf`, 'utf8'));
  const values = [...locals.matchAll(/^\s*(bucket_[a-z_]+)\s*=\s*"([^"]*)"/gm)].map((m) => m[2]);
  assert.ok(values.includes('${local.name}-files'));
  assert.equal(new Set(values).size, values.length, 'every bucket local names another bucket');
});

test('#2257 / ARC-06 FR 5: the files bucket is versioned in code, not in a comment, and an enabled rule expires old versions', () => {
  const [bucket] = resources('oci_objectstorage_bucket', START_DIR).filter((b) => b.labels[1] === 'files');
  assert.match(code(bucket.body), /^\s*versioning\s*=\s*"Enabled"\s*$/m);
  const [rule] = resources('oci_objectstorage_object_lifecycle_policy', START_DIR).filter((b) => b.labels[1] === 'files');
  const body = code(rule.body);
  assert.equal(body.match(/\brules\s*\{/g)?.length, 1, 'one rule');
  assert.match(body, /^\s*action\s*=\s*"DELETE"\s*$/m);
  assert.match(body, /^\s*target\s*=\s*"previous-object-versions"\s*$/m);
  assert.match(body, /^\s*is_enabled\s*=\s*true\s*$/m);
  assert.match(body, /^\s*time_amount\s*=\s*(var\.backup_retention_days|local\.copy_keep_days)\s*$/m);
});
