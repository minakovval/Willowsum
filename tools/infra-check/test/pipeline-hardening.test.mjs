// CICD-07 FR1, CICD-12 (release cloud C2), security review of PR #1404: guards of the infra pipeline that the
// first tests did not pin. Static rules: nothing here runs against the cloud.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';

const read = (p) => fs.readFileSync(path.join(REPO_ROOT, p), 'utf8');
const wfText = read('.github/workflows/infra.yml');
const script = read('infra/start/ci/tofu-run.sh');
const at = (re) => {
  const m = re.exec(script);
  assert.ok(m, String(re));
  return m.index;
};

test('CICD-12: every file the script writes is private to the runner user (umask 077 before the first file)', () => {
  assert.ok(at(/^umask 077$/m) < at(/^work="\$\(mktemp -d\)"$/m));
  assert.ok(at(/^umask 077$/m) < at(/openssl genrsa/));
});

test('CICD-12: the session key and token live only in a fresh temporary folder that the exit trap removes', () => {
  assert.match(script, /^work="\$\(mktemp -d\)"$/m, 'not under RUNNER_TEMP or the workspace (artifacts, caches)');
  assert.match(script, /^trap 'rm -rf "\$work" "\$HOME\/\.oci"' EXIT$/m);
  assert.ok(at(/^trap /m) < at(/openssl genrsa/), 'the trap is set before the key exists');
  assert.match(script, /openssl genrsa -out "\$work\/session\.pem"/);
  assert.match(script, /printf '%s' "\$upst" >"\$work\/session\.token"/);
  const commands = script.replace(/^\s*#.*$/gm, '');
  for (const m of commands.matchAll(/\s>(?!&)\s*"?([^"\s|;)]+)/g)) {
    assert.match(m[1], /^\$work\/|^\$HOME\/\.oci\/config$|^\$\{PLAN_SUMMARY:\?\}$|^\/dev\/null$/, `writes only to the temporary folder: ${m[1]}`);
  }
});

test('CICD-12: the GitHub token, the session token and the passphrase are masked before anything can print them', () => {
  for (const v of ['jwt', 'upst', 'state_passphrase']) {
    assert.match(script, new RegExp(`^echo "::add-mask::\\$${v}"$`, 'm'), v);
  }
  assert.ok(at(/add-mask::\$jwt/) < at(/subject_token=\$jwt/));
  assert.ok(at(/add-mask::\$upst/) < at(/printf '%s' "\$upst"/));
  assert.ok(at(/add-mask::\$state_passphrase/) < at(/export TF_VAR_state_passphrase/));
});

test('CICD-12 (N3): the plan text is never printed or published; only a summary without values leaves the script', () => {
  const code = (t) => t.replace(/^\s*#.*$/gm, '');
  // tofu's stdout of `plan` goes nowhere; the readable plan (`show` without -json) is never run.
  assert.match(script, /tofu -chdir="\$start_dir" plan [^\n]*-out="\$\{PLAN_FILE:\?\}" >\/dev\/null$/m);
  assert.doesNotMatch(code(script), /\btofu\b[^\n]*\bshow\b(?![^\n]*-json)/);
  // `show -json` holds sensitive values in clear: it is only piped into the jq filter, never stored or printed.
  const shows = [...code(script).matchAll(/^.*\bshow\b.*-json.*$/gm)].map((m) => m[0]);
  assert.equal(shows.length, 1);
  assert.match(shows[0], /^\s*tofu -chdir="\$start_dir" show -json "\$PLAN_FILE" \| jq -r '$/);
  const filter = /show -json[^\n]*\| jq -r '([\s\S]*?)' >"\$\{PLAN_SUMMARY:\?\}"/.exec(script);
  assert.ok(filter, 'the jq filter writes the summary file');
  assert.match(filter[1], /\.address/);
  assert.doesNotMatch(filter[1], /\.(before|after|after_sensitive|after_unknown|values|planned_values|prior_state)\b|\.change\.(?!actions\b)|\.change\b(?!\.)/, 'no attribute values in the summary');
  for (const t of [script, wfText]) assert.doesNotMatch(code(t), /\bTF_LOG\b|OCI_GO_SDK_DEBUG|ACTIONS_STEP_DEBUG/);
  // The workflow publishes only that file: never a plan text, never the plan file, no `tofu` in a publishing step.
  const w = code(wfText);
  assert.doesNotMatch(w, /plan\.txt|PLAN_TEXT|tofu show|head -c/);
  assert.match(w, /cat "\$PLAN_SUMMARY"/);
  assert.doesNotMatch(w, /cat\s+[^\n]*(tfplan|PLAN_FILE)/);
  assert.equal([...w.matchAll(/GITHUB_STEP_SUMMARY/g)].length, 1);
  assert.equal([...w.matchAll(/comments" -F body=@/g)].length, 1);
});

test('CICD-12: the token exchange and the OIDC request use TLS and the identity domain as audience', () => {
  assert.match(wfText, /^ {2}OCI_DOMAIN_URL: https:\/\/idcs-[0-9a-f]{32}\.identity\.oraclecloud\.com$/m);
  assert.match(script, /"\$ACTIONS_ID_TOKEN_REQUEST_URL&audience=\$OCI_DOMAIN_URL"/);
  assert.match(script, /-X POST "\$OCI_DOMAIN_URL\/oauth2\/v1\/token"/);
  assert.doesNotMatch(script, /curl[^\n]*(\s-k\b|--insecure)|http:\/\//);
});

test('CICD-07 FR1: one run at a time and a running plan or apply is never cancelled by the next run', () => {
  assert.match(wfText, /^concurrency:\n {2}group: infra-production\n {2}cancel-in-progress: false$/m);
  assert.doesNotMatch(wfText.slice(wfText.indexOf('\njobs:')), /concurrency:/, 'no job overrides the workflow group');
});

test('CICD-12: no job keeps the GitHub token in the checkout', () => {
  const all = [...wfText.matchAll(/uses: actions\/checkout@/g)].length;
  const off = [...wfText.matchAll(/uses: actions\/checkout@[^\n]*\n\s+with:\n\s+persist-credentials: false\n/g)].length;
  assert.ok(all > 0);
  assert.equal(off, all);
});

test('CICD-12: the only artifact is the encrypted plan, kept one day, made only for an apply', () => {
  const uploads = wfText.split(/\n(?= {6}- )/).filter((s) => /uses: actions\/upload-artifact@/.test(s));
  assert.equal(uploads.length, 1);
  const u = uploads[0];
  assert.match(u, /^\s+if: \$\{\{ github\.event_name == 'workflow_dispatch' && inputs\.apply \}\}$/m);
  assert.match(u, /^\s+path: \$\{\{ runner\.temp \}\}\/tfplan(\s+#.*)?$/m);
  assert.equal([...u.matchAll(/path:/g)].length, 1);
  assert.match(u, /retention-days: 1$/m);
});

test('CICD-03 (N4): the provider lock is committed and the pipeline never changes it', () => {
  const lock = read('infra/start/.terraform.lock.hcl');
  assert.match(lock, /provider "registry\.opentofu\.org\/oracle\/oci" \{\n {2}version {5}= "9\.11\.0"/);
  assert.match(lock, /"h1:[A-Za-z0-9+/]{43}="/);
  assert.match(lock, /"zh:[0-9a-f]{64}"/);
  assert.match(script, /tofu -chdir="\$start_dir" init -input=false -lockfile=readonly /);
  assert.match(read('infra/start/versions.tf'), /version = "= 9\.11\.0"/);
});
