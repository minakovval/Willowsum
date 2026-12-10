// Security guards of infra/start that the static rules in start.test.mjs did not pin (security review of PR #1378):
// each test fails when its guard is weakened.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { REPO_ROOT, START_DIR, allBlocks, code, resources } from "../lib/hcl.mjs";

const read = (rel) => fs.readFileSync(path.join(START_DIR, rel), "utf8");
const statementsOf = (name) => {
  const [p] = resources("oci_identity_policy").filter((x) => x.labels[1] === name);
  assert.ok(p, `policy ${name} exists`);
  return [...p.body.matchAll(/^\s*"(Allow [^\n]*)",?$/gm)].map((m) => m[1]);
};

test("NFR-16 / CICD-12: the server policy grants exactly the key use, the files bucket and add/read on the copies", () => {
  const st = statementsOf("server");
  assert.equal(st.length, 3, "no extra server statement");
  const S = "\\$\\{local\\.server_group\\}";
  const C = "\\$\\{local\\.compartment\\}";
  const allowed = [
    new RegExp(
      `^Allow ${S} to use keys in ${C} where target\\.key\\.id = '\\$\\{oci_kms_key\\.master\\.id\\}'$`,
    ),
    new RegExp(
      `^Allow ${S} to manage objects in ${C} where target\\.bucket\\.name = '\\$\\{oci_objectstorage_bucket\\.files\\.name\\}'$`,
    ),
    new RegExp(
      `^Allow ${S} to manage objects in ${C} where all \\{any \\{target\\.bucket\\.name = '\\$\\{oci_objectstorage_bucket\\.backups\\.name\\}', target\\.bucket\\.name = '\\$\\{oci_objectstorage_bucket\\.secrets_backup\\.name\\}'\\}, any \\{request\\.permission = 'OBJECT_CREATE', request\\.permission = 'OBJECT_INSPECT', request\\.permission = 'OBJECT_READ'\\}\\}$`,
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

test("CICD-04: no access policy is tenancy-wide; both live in the IaC compartment", () => {
  for (const name of ["server", "services"]) {
    const [p] = resources("oci_identity_policy").filter((x) => x.labels[1] === name);
    assert.match(p.body, /compartment_id\s*=\s*local\.compartment_id/, name);
    for (const s of statementsOf(name)) {
      assert.doesNotMatch(s, /\bin tenancy\b/, `${name}: ${s}`);
      assert.match(s, / in \$\{local\.compartment\}( |$)/, `${name}: ${s}`);
    }
  }
  assert.match(read("access.tf"), /compartment\s*=\s*"compartment id \$\{local\.compartment_id\}"/);
});

test("CICD-12: the dynamic group matches the one manual server and nothing else", () => {
  const [group] = resources("oci_identity_dynamic_group");
  const rule = /matching_rule\s*=\s*"([^\n]*)"\s*$/m.exec(group.body)?.[1];
  assert.equal(rule, "ALL {instance.id = '${var.server_ocid}'}");
});

test("CICD-04: the IaC compartment is the one passed in or the one created, never the tenancy root", () => {
  assert.match(
    read("compartment.tf"),
    /compartment_id\s*=\s*var\.compartment_ocid != "" \? var\.compartment_ocid : one\(oci_identity_compartment\.env\[\*\]\.id\)/,
  );
  // Only these must sit in the root: the dynamic group (OCI requires it), the compartment itself, the
  // tenancy-wide budget and quota, the namespace lookup.
  const rootOk = new Set([
    "oci_identity_dynamic_group",
    "oci_identity_compartment",
    "oci_budget_budget",
    "oci_limits_quota",
    "oci_objectstorage_namespace",
  ]);
  for (const b of allBlocks()) {
    const m = /^\s*compartment_id\s*=\s*(\S+)/m.exec(b.body);
    if (!m || !["resource", "data"].includes(b.kind) || rootOk.has(b.labels[0])) continue;
    assert.equal(m[1], "local.compartment_id", `${b.labels.join(".")}`);
  }
});

test("NFR-17: the region variable accepts only EU regions", () => {
  const src = /variable "region"[^]*?can\(regex\("((?:[^"\\]|\\.)*)", var\.region\)\)/.exec(
    read("variables.tf"),
  )?.[1];
  assert.ok(src, "region has a regex validation");
  const re = new RegExp(src.replaceAll("\\\\", "\\"));
  for (const ok of ["eu-madrid-3", "eu-frankfurt-1"]) assert.ok(re.test(ok), ok);
  for (const bad of ["us-ashburn-1", "uk-london-1", "ap-tokyo-1", "eu-madrid-3x"])
    assert.ok(!re.test(bad), bad);
});

test("CICD-12 FR1: examples and docs in infra/start hold placeholders only, no OCID or e-mail address", () => {
  const ex = read("env/secrets.tfvars.example");
  const values = [...ex.matchAll(/^\s*#?\s*([a-z_]+)\s*=\s*("[^"]*"|\S+)/gm)];
  assert.ok(values.length >= 4);
  for (const [, key, value] of values) assert.match(value, /^"<[^"<>]+>"$/, `${key}: placeholder only`);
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
  for (const f of walk(START_DIR)) {
    // The compartment of production (owner, 2026-12-10) is the only OCID kept in the folder: an address, not a secret.
    const t = fs
      .readFileSync(f, "utf8")
      .replace(/^compartment_ocid\s*=\s*"ocid1\.compartment\.oc1\.\.[a-z0-9]+"$/m, "")
      .replace(/ocid1\.compartment\.oc1\.\.[a-z0-9]+/g, (m) => (f.endsWith("production.tfvars") ? "" : m));
    assert.doesNotMatch(t, /ocid1\.[a-z]+\.oc\d\./, `${f}: no OCID`);
    assert.doesNotMatch(t, /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z0-9.-]+/, `${f}: no e-mail address`);
  }
});

test("CICD-12 FR1: filled-in variable files (OCIDs, alert e-mail, state passphrase) are git-ignored wherever tofu loads them", () => {
  for (const file of [
    "infra/start/secrets.auto.tfvars",
    "infra/start/terraform.tfvars",
    "infra/start/env/secrets.auto.tfvars",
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
