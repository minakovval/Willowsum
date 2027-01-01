// Security guards of infra/start and infra/start-owner that the static rules in start.test.mjs did not pin (security review of PR #1378):
// each test fails when its guard is weakened.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { REPO_ROOT, START_DIR, OWNER_DIR, allBlocks, code, resources } from "../lib/hcl.mjs";

const read = (rel) => fs.readFileSync(path.join(START_DIR, rel), "utf8");
const readOwner = (rel) => fs.readFileSync(path.join(OWNER_DIR, rel), "utf8");
const statementsOf = (name) => {
  const [p] = resources("oci_identity_policy", OWNER_DIR).filter((x) => x.labels[1] === name);
  assert.ok(p, `policy ${name} exists`);
  return [...p.body.matchAll(/^\s*"(Allow [^\n]*)",?$/gm)].map((m) => m[1]);
};

test("NFR-16 / CICD-12: the server policy grants exactly the key use, the files bucket, add/read on the copies and on the erasure log, read of the API image repository, its delivery bucket and its own Run Commands", () => {
  const st = statementsOf("server");
  assert.equal(st.length, 11, "no extra server statement (two of them only with the second-region switch)");
  const S = "\\$\\{local\\.server_group\\}";
  const C = "\\$\\{local\\.compartment\\}";
  const allowed = [
    new RegExp(
      `^Allow ${S} to use keys in ${C} where all \\{target\\.key\\.id = '\\$\\{var\\.master_key_id\\}', any \\{request\\.permission = 'KEY_ENCRYPT', request\\.permission = 'KEY_DECRYPT', request\\.permission = 'KEY_READ'\\}\\}$`,
    ),
    new RegExp(
      `^Allow ${S} to manage objects in ${C} where all \\{target\\.bucket\\.name = '\\$\\{local\\.bucket_files\\}', any \\{request\\.permission = 'OBJECT_CREATE', request\\.permission = 'OBJECT_INSPECT', request\\.permission = 'OBJECT_READ'\\}\\}$`,
    ),
    new RegExp(
      `^Allow ${S} to manage objects in ${C} where all \\{any \\{target\\.bucket\\.name = '\\$\\{local\\.bucket_backups\\}', target\\.bucket\\.name = '\\$\\{local\\.bucket_secrets_backup\\}'\\}, any \\{request\\.permission = 'OBJECT_CREATE', request\\.permission = 'OBJECT_INSPECT', request\\.permission = 'OBJECT_READ'\\}\\}$`,
    ),
    // CICD-07@cloud FR 2: the copy buckets in the second EU region, the same add/read only (off, Q-065 «а»).
    new RegExp(
      `^Allow ${S} to manage objects in ${C} where all \\{any \\{target\\.bucket\\.name = '\\$\\{local\\.bucket_backups_second_region\\}', target\\.bucket\\.name = '\\$\\{local\\.bucket_secrets_backup_second_region\\}'\\}, any \\{request\\.permission = 'OBJECT_CREATE', request\\.permission = 'OBJECT_INSPECT', request\\.permission = 'OBJECT_READ'\\}\\}$`,
    ),
    // NFR-16@cloud FR 9 (#2166): the erasure log, add/list/read only, in Madrid and behind the switch in the second region.
    ...["bucket_erasure_log", "bucket_erasure_log_second_region"].map(
      (b) =>
        new RegExp(
          `^Allow ${S} to manage objects in ${C} where all \\{target\\.bucket\\.name = '\\$\\{local\\.${b}\\}', any \\{request\\.permission = 'OBJECT_CREATE', request\\.permission = 'OBJECT_INSPECT', request\\.permission = 'OBJECT_READ'\\}\\}$`,
        ),
    ),
    // C5c part 2 (ADR-0016): the server pulls the API image by digest with its own principal — read only, one repository.
    new RegExp(
      `^Allow ${S} to read repos in ${C} where all \\{target\\.repo\\.name = '\\$\\{local\\.registry_repository\\}', any \\{request\\.permission = 'REPOSITORY_INSPECT', request\\.permission = 'REPOSITORY_READ'\\}\\}$`,
    ),
    // ADR-0016 (а): the delivery bucket — list (names), read requests/, create results/; never overwrite or delete.
    ...[
      ["", "OBJECT_INSPECT"],
      [", target\\.object\\.name = 'requests/\\*'", "OBJECT_READ"],
      [", target\\.object\\.name = 'results/\\*'", "OBJECT_CREATE"],
    ].map(
      ([name, permission]) =>
        new RegExp(
          `^Allow ${S} to manage objects in ${C} where all \\{target\\.bucket\\.name = '\\$\\{local\\.bucket_delivery\\}'${name}, any \\{request\\.permission = '${permission}'\\}\\}$`,
        ),
    ),
    // C5c part 3 (ADR-0016): the Run Command plugin fetches and answers only the commands addressed to this instance.
    new RegExp(
      `^Allow ${S} to use instance-agent-command-execution-family in ${C} where request\\.instance\\.id = target\\.instance\\.id$`,
    ),
  ];
  for (const s of st)
    assert.ok(
      allowed.some((re) => re.test(s)),
      `not on the allow-list: ${s}`,
    );
  for (const re of allowed)
    assert.ok(
      st.some((s) => re.test(s)),
      `missing: ${re}`,
    );
});

test("ARC-06 FR 1 / CICD-12 FR 4: the server may only encrypt, decrypt and read the one master key; the storage key and key management stay out of reach", () => {
  const keyStatements = statementsOf("server").filter((s) => / keys /.test(s));
  assert.equal(keyStatements.length, 1, "one statement about keys");
  const [s] = keyStatements;
  assert.match(s, /target\.key\.id = '\$\{var\.master_key_id\}'/);
  assert.doesNotMatch(s, /storage_key_id/, "the storage key is for the cloud services, not the server");
  const permissions = [...s.matchAll(/request\.permission = '([A-Z_]+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(permissions, ['KEY_DECRYPT', 'KEY_ENCRYPT', 'KEY_READ']);
  // No verb that manages keys, vaults or secrets, and no other key permission, anywhere in the server's policy.
  assert.doesNotMatch(
    statementsOf("server").join("\n"),
    /KEY_(DELETE|EXPORT|SIGN|CREATE|IMPORT)|key-family|vault-family|secret-family|manage (keys|vaults)/,
  );
});

test("CICD-04: no access policy is tenancy-wide; both live in the IaC compartment", () => {
  for (const name of ["server", "services"]) {
    const [p] = resources("oci_identity_policy", OWNER_DIR).filter((x) => x.labels[1] === name);
    assert.match(p.body, /compartment_id\s*=\s*local\.compartment_id/, name);
    for (const s of statementsOf(name)) {
      assert.doesNotMatch(s, /\bin tenancy\b/, `${name}: ${s}`);
      assert.match(s, / in \$\{local\.compartment\}( |$)/, `${name}: ${s}`);
    }
  }
  assert.match(readOwner("access.tf"), /compartment\s*=\s*"compartment id \$\{local\.compartment_id\}"/);
});

test("CICD-12: the dynamic group matches the one manual server and nothing else", () => {
  const [group] = resources("oci_identity_dynamic_group", OWNER_DIR);
  const rule = /matching_rule\s*=\s*"([^\n]*)"\s*$/m.exec(group.body)?.[1];
  assert.equal(rule, "ALL {instance.id = '${var.server_ocid}'}");
});

test("CICD-04: the IaC compartment is the one passed in or the one created, never the tenancy root", () => {
  assert.match(
    read("compartment.tf"),
    /compartment_id\s*=\s*var\.compartment_ocid != "" \? var\.compartment_ocid : one\(oci_identity_compartment\.env\[\*\]\.id\)/,
  );
  // Only these must sit in the root of the CI root: the compartment itself and the namespace lookup. (The dynamic
  // group, budget and quota are tenancy-level and live in the owner root; its test is in owner.test.mjs.)
  const rootOk = new Set(["oci_identity_compartment", "oci_objectstorage_namespace"]);
  for (const b of allBlocks()) {
    const m = /^\s*compartment_id\s*=\s*(\S+)/m.exec(b.body);
    if (!m || !["resource", "data"].includes(b.kind) || rootOk.has(b.labels[0])) continue;
    assert.equal(m[1], "local.compartment_id", `${b.labels.join(".")}`);
  }
});

test("NFR-17 / CICD-07@cloud FR 2: the region and the second copy region accept only EU regions, in both roots", () => {
  for (const [root, text] of [["infra/start", read("variables.tf")], ["infra/start-owner", readOwner("variables.tf")]]) {
    for (const v of ["region", "backup_region"]) {
      const src = new RegExp(`variable "${v}"\\s*\\{[^]*?can\\(regex\\("((?:[^"\\\\]|\\\\.)*)", var\\.${v}\\)\\)`).exec(text)?.[1];
      assert.ok(src, `${root}: ${v} has a regex validation`);
      const re = new RegExp(src.replaceAll("\\\\", "\\"));
      for (const ok of ["eu-madrid-3", "eu-frankfurt-1"]) assert.ok(re.test(ok), `${root} ${v}: ${ok}`);
      for (const bad of ["us-ashburn-1", "uk-london-1", "ap-tokyo-1", "eu-madrid-3x"])
        assert.ok(!re.test(bad), `${root} ${v}: ${bad}`);
    }
  }
});

test("CICD-07@cloud FR 2 / Q-065 «а»: the owner root grants nothing in the second region while its switch is off", () => {
  const access = readOwner("access.tf");
  assert.match(/variable "backup_region_enabled"\s*\{([^]*?)\n\}/.exec(readOwner("variables.tf"))?.[1] ?? "", /default\s*=\s*false/);
  assert.doesNotMatch(code(readOwner("env/production.tfvars")), /backup_region/, "production keeps the default (off)");
  for (const name of ["server", "services"]) {
    const [p] = resources("oci_identity_policy", OWNER_DIR).filter((x) => x.labels[1] === name);
    const [always, gated] = p.body.split(/\], var\.backup_region_enabled \? \[/);
    assert.ok(gated, `${name}: the second-region statements sit behind the switch`);
    assert.doesNotMatch(always, /second_region|backup_region/, `${name}: nothing about the second region outside the switch`);
    assert.match(gated, /\] : \[\]\)\s*$/, `${name}: off means no statement`);
  }
  assert.match(access, /"Allow service objectstorage-\$\{var\.backup_region\} to manage object-family in \$\{local\.compartment\}",\n\s*\] : \[\]\)/);
  const locals = readOwner("locals.tf");
  assert.match(locals, /bucket_backups_second_region\s*=\s*"\$\{local\.name\}-backups-second-region"/);
  assert.match(locals, /bucket_secrets_backup_second_region\s*=\s*"\$\{local\.name\}-secrets-backup-second-region"/);
  assert.match(read("storage.tf"), /name\s*=\s*"\$\{local\.name\}-\$\{each\.key\}-second-region"/, "infra/start makes those names");
});

test("CICD-12 FR1: examples and docs in infra/start and infra/start-owner hold placeholders only, no OCID or e-mail address", () => {
  for (const [ex, min] of [[read("env/secrets.tfvars.example"), 2], [readOwner("env/secrets.tfvars.example"), 6]]) {
    const values = [...ex.matchAll(/^\s*#?\s*([a-z_]+)\s*=\s*("[^"]*"|\S+)/gm)];
    assert.ok(values.length >= min);
    for (const [, key, value] of values) assert.match(value, /^"<[^"<>]+>"$/, `${key}: placeholder only`);
  }
  const walk = (dir) =>
    fs
      .readdirSync(dir, { withFileTypes: true })
      .flatMap((e) =>
        e.name === ".terraform"
          ? []
          : e.isDirectory()
            ? walk(path.join(dir, e.name))
            : [path.join(dir, e.name)],
      );
  for (const f of [...walk(START_DIR), ...walk(OWNER_DIR)]) {
    // The compartment of production (owner, 2026-12-10) is the only OCID kept in the folder: an address, not a secret.
    const t = fs
      .readFileSync(f, "utf8")
      .replace(/^compartment_ocid\s*=\s*"ocid1\.compartment\.oc1\.\.[a-z0-9]+"$/m, "")
      .replace(/ocid1\.compartment\.oc1\.\.[a-z0-9]+/g, (m) => (/production\.tfvars$/.test(f) ? "" : m));
    assert.doesNotMatch(t, /ocid1\.[a-z]+\.oc\d\./, `${f}: no OCID`);
    assert.doesNotMatch(t, /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z0-9.-]+/, `${f}: no e-mail address`);
  }
});

test("CICD-12 FR1: filled-in variable files (OCIDs, alert e-mail, state passphrase) are git-ignored wherever tofu loads them", () => {
  for (const file of [
    "infra/start/secrets.auto.tfvars",
    "infra/start/terraform.tfvars",
    "infra/start/env/secrets.auto.tfvars",
    "infra/start-owner/secrets.auto.tfvars",
    "infra/start-owner/terraform.tfvars",
    "infra/start-owner/env/secrets.auto.tfvars",
    "infra/start-owner/env/production.s3.tfbackend",
  ]) {
    assert.equal(
      spawnSync("git", ["check-ignore", "-q", "--no-index", file], { cwd: REPO_ROOT }).status,
      0,
      file,
    );
  }
  assert.match(
    read("env/secrets.tfvars.example"),
    /infra\/start\/secrets\.auto\.tfvars/,
    "the example names the auto-loaded, ignored path",
  );
});
