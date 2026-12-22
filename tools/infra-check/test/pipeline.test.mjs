// CICD-07 FR1, CICD-12 (release cloud C2): the state backend, the encryption, the access of the pipeline to the
// cloud and the workflow that plans and applies. Static rules: nothing here runs against the cloud.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { REPO_ROOT, START_DIR, code, tfFiles } from '../lib/hcl.mjs';

const read = (p) => fs.readFileSync(path.join(REPO_ROOT, p), 'utf8');
const wfText = read('.github/workflows/infra.yml');
const script = read('infra/start/ci/tofu-run.sh');
const backend = read('infra/start/env/backend.s3.tfbackend.example');
const versions = read('infra/start/versions.tf');

/** Text of one top-level job of infra.yml (jobs are indented by two spaces). */
function job(name) {
  const m = new RegExp(`^  ${name}:\\n([^]*?)(?=^  [a-z-]+:\\n|(?![^]))`, 'm').exec(wfText.slice(wfText.indexOf('\njobs:')));
  assert.ok(m, `job ${name}`);
  return m[1];
}
const workflows = fs
  .readdirSync(path.join(REPO_ROOT, '.github/workflows'))
  .filter((n) => /\.ya?ml$/.test(n))
  .map((n) => ({ name: n, text: read(`.github/workflows/${n}`) }));

test('CICD-07 FR1: the state backend is the private versioned bucket in Madrid, reached through the namespace endpoint', () => {
  const v = (k) => new RegExp(`^${k}\\s*=\\s*"([^"]*)"`, 'm').exec(backend)?.[1];
  assert.equal(v('bucket'), 'willowsum-tofu-state');
  assert.equal(v('key'), 'start/<environment>.tfstate');
  assert.equal(v('region'), 'eu-madrid-3');
  assert.match(backend, /endpoints\s*=\s*\{\s*s3\s*=\s*"https:\/\/axpdlp0dnaa8\.compat\.objectstorage\.eu-madrid-3\.oraclecloud\.com"\s*\}/);
  assert.match(backend, /use_path_style\s*=\s*true/);
  assert.match(versions, /backend "s3" \{\}/, 'the backend details are in the file, not in the code');
  // The same file feeds the pipeline, with the environment filled in.
  assert.match(script, /backend\.s3\.tfbackend\.example/);
  assert.match(script, /s\/<environment>\/production\//);
  assert.doesNotMatch(code(backend), /access_key|secret_key|token/i, 'no credentials in the backend file');
});

test('CICD-12: state and plan encryption is on and enforced; the passphrase is read from the Vault at run time, never from GitHub', () => {
  assert.match(versions, /state\s*\{\s*method\s*=\s*method\.aes_gcm\.state\s*enforced\s*=\s*true/);
  assert.match(versions, /plan\s*\{\s*method\s*=\s*method\.aes_gcm\.state\s*enforced\s*=\s*true/);
  assert.match(script, /oci secrets secret-bundle get[^]*--secret-id "\$OCI_STATE_PASSPHRASE_SECRET_ID"/);
  assert.match(script, /export TF_VAR_state_passphrase="\$state_passphrase"/);
  assert.doesNotMatch(wfText, /secrets\.[A-Z_]*(PASSPHRASE|ENCRYPTION)/i, 'no passphrase secret in GitHub');
  assert.doesNotMatch(script, />>\s*"?\$GITHUB_ENV|>\s*\S*passphrase/i, 'the passphrase goes to no file and not to the job environment');
});

test('Q-066 а′: GitHub keeps exactly the two narrow secrets; every other value is an environment variable', () => {
  const secrets = [...new Set([...wfText.matchAll(/secrets\.([A-Z0-9_]+)/g)].map((m) => m[1]))].sort();
  assert.deepEqual(secrets, ['OCI_EXCHANGE_CLIENT_SECRET', 'OCI_STATE_SECRET_KEY']);
  for (const { name, text } of workflows) {
    for (const [, s] of text.matchAll(/secrets\.(OCI_[A-Z0-9_]+)/g)) {
      assert.ok(['OCI_EXCHANGE_CLIENT_SECRET', 'OCI_STATE_SECRET_KEY'].includes(s), `${name}: ${s}`);
    }
  }
});

test('CICD-12: no long-lived OCI key anywhere; the cloud is reached through the token exchange', () => {
  for (const [file, text] of [['workflow', wfText], ['script', script], ...tfFiles().map((f) => [f.name, f.text])]) {
    assert.doesNotMatch(code(text), /OCI_(CLI_)?(USER|FINGERPRINT|KEY_FILE|PRIVATE_KEY)|private_key(_path)?\s*=|user_ocid|BEGIN (RSA |EC )?PRIVATE KEY/i, `${file}: no API key`);
  }
  for (const { name, text } of workflows) assert.doesNotMatch(text, /OCI_API_KEY|OCI_PRIVATE_KEY|OCI_FINGERPRINT|OCI_USER_OCID/, name);
  assert.match(script, /grant_type=urn:ietf:params:oauth:grant-type:token-exchange/);
  assert.match(script, /requested_token_type=urn:oci:token-type:oci-upst/);
  assert.match(script, /\/oauth2\/v1\/token/);
  assert.match(script, /subject_token_type=jwt/);
  assert.match(script, /jq -r '\.token \/\/ \.access_token/, 'Oracle documents the response field as `token`');
  assert.match(script, /ACTIONS_ID_TOKEN_REQUEST_URL/);
  assert.match(script, /openssl genrsa[^]*trap 'rm -rf|trap 'rm -rf[^]*openssl genrsa/, 'the session key is temporary and removed at exit');
  assert.match(script, /TF_VAR_auth=SecurityToken/);
  assert.match(read('infra/start/providers.tf'), /auth\s*=\s*var\.auth[^]*variable|variable "auth"[^]*default\s*=\s*"APIKey"/);
  // The client secret never appears on a command line.
  assert.match(script, /printf 'user = "%s:%s"\\n'[^|]*\|\s*curl -sS -K -/);
  assert.doesNotMatch(script, /curl[^\n]*(-u |--user )/);
  assert.match(script, /export AWS_SECRET_ACCESS_KEY="\$OCI_STATE_SECRET_KEY"|AWS_SECRET_ACCESS_KEY="\$OCI_STATE_SECRET_KEY"/);
});

test('CICD-07 FR1 / CICD-12: apply runs only on main, only by hand, only behind the environment approval; plan also needs it', () => {
  const on = wfText.slice(wfText.indexOf('\non:'), wfText.indexOf('\npermissions:'));
  assert.match(on, /push:\s*\n\s*branches: \[main\]/);
  assert.match(on, /workflow_dispatch:/);
  assert.doesNotMatch(on, /schedule:|pull_request|workflow_run|repository_dispatch/, 'nothing starts an apply by itself');
  const apply = job('apply');
  assert.match(apply, /^\s*environment: production$/m);
  assert.match(apply, /if: \$\{\{ github\.event_name == 'workflow_dispatch' && inputs\.apply && github\.ref == 'refs\/heads\/main' \}\}/);
  assert.match(apply, /needs: plan/);
  assert.match(apply, /tofu-run\.sh apply/);
  assert.match(wfText, /apply:[^]*?default: false/, 'the input defaults to plan only');
  const plan = job('plan');
  assert.match(plan, /^\s*environment: production$/m, 'the trust accepts only environment:production');
  assert.match(plan, /github\.ref == 'refs\/heads\/main'/);
  assert.doesNotMatch(plan, /tofu-run\.sh apply|tofu apply/);
  // The script applies only a saved plan, never a fresh one.
  assert.match(script, /apply -input=false -no-color "\$\{PLAN_FILE:\?\}"/);
  assert.doesNotMatch(script, /-auto-approve|destroy/);
  for (const t of [wfText, script]) assert.doesNotMatch(t, /tofu[^\n]*-auto-approve/);
});

test('CICD-12: workflow permissions are least privilege; only the jobs in the environment can ask for an OIDC token', () => {
  assert.match(wfText, /^permissions: \{\}$/m, 'no default token rights');
  for (const name of ['plan', 'apply']) {
    const j = job(name);
    const perms = /permissions:\n((?:\s{6}[a-z-]+: (?:read|write).*\n)+)/.exec(j)?.[1] ?? '';
    const keys = Object.fromEntries([...perms.matchAll(/^\s+([a-z-]+): (read|write)/gm)].map((m) => [m[1], m[2]]));
    assert.equal(keys['id-token'], 'write', `${name}: the exchange needs it`);
    assert.equal(keys.contents, 'read', name);
    for (const [k, v] of Object.entries(keys)) {
      if (v === 'write') assert.ok(k === 'id-token' || (name === 'plan' && k === 'pull-requests'), `${name}: write ${k}`);
    }
    assert.doesNotMatch(wfText, /permissions: write-all/);
  }
  assert.doesNotMatch(wfText, /contents: write|packages: write|actions: write|checks: write/);
  // No job outside the environment may read an OIDC token. The one other trust (CICD-12@cloud FR 11, C5c) is the push
  // job of image-build.yml and of drill-image.yml in the environment `registry`, and (CICD-12@cloud FR 12, C5c part 3) the deploy job of
  // delivery.yml in `production-deploy`; their rules: tools/pr-rules/test/cicd12-secrets.test.mjs.
  for (const { name, text } of workflows.filter((w) => w.name !== 'infra.yml')) {
    if (name === 'delivery.yml') {
      assert.equal([...text.matchAll(/id-token:\s*write/g)].length, 1, `${name}: one job asks for an OIDC token`);
      assert.match(text, /^ {2}deploy:\n(?: {4}.*\n)*? {4}environment: production-deploy\n {4}permissions:\n {6}id-token: write/m, `${name}: only the deploy job, in production-deploy`);
      continue;
    }
    if (name === 'restore-drill.yml') {
      // CICD-07@cloud FR 3 (C7a part 2): the drill job, in `restore-drill`, starts one Run Command; nothing else asks for a token.
      assert.equal([...text.matchAll(/id-token:\s*write/g)].length, 1, `${name}: one job asks for an OIDC token`);
      assert.match(text, /^ {2}drill:\n(?: {4}.*\n)*? {4}environment: restore-drill\n {4}permissions:\n {6}id-token: write/m, `${name}: only the drill job, in restore-drill`);
      continue;
    }
    if (name === 'drill-image.yml') {
      assert.equal([...text.matchAll(/id-token:\s*write/g)].length, 1, `${name}: one job asks for an OIDC token`);
      assert.match(text, /^ {2}drill-push:\n(?: {4}.*\n)*? {4}environment: registry\n {4}permissions:\n {6}id-token: write/m, `${name}: only the push job, in registry`);
      continue;
    }
    if (name === 'image-build.yml') {
      const tokens = [...text.matchAll(/id-token:\s*write/g)].length;
      assert.equal(tokens, 1, `${name}: one job asks for an OIDC token`);
      assert.match(text, /^ {2}api-push:\n(?: {4}.*\n)*? {4}environment: registry\n {4}permissions:\n {6}id-token: write/m, `${name}: only the push job, in registry`);
      continue;
    }
    assert.doesNotMatch(text, /id-token:\s*write/, `${name}: the cloud trust is for infra.yml only`);
  }
});

test('CICD-03 / CICD-12: no workflow runs on pull_request_target or hands secrets to a pull request; every action is pinned by SHA', () => {
  for (const { name, text } of workflows) {
    assert.doesNotMatch(code(text), /pull_request_target/, name);
  }
  assert.doesNotMatch(code(wfText), /pull_request|github\.event\.(pull_request|issue|comment|head_commit\.message)/, 'infra.yml has no PR trigger and reads no PR text');
  assert.match(wfText, /github\.repository == 'minakovval\/Willowsum'/);
  for (const { name, text } of workflows) {
    for (const m of text.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)) {
      if (m[1].startsWith('./')) continue;
      assert.match(m[1], /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/, `${name}: ${m[1]} is pinned by a full commit SHA`);
    }
  }
  for (const m of wfText.matchAll(/^\s*-?\s*uses:\s*\S+(.*)$/gm)) assert.match(m[1], /# v\d+\.\d+\.\d+/, 'the version is in a comment');
  const version = /required_version\s*=\s*"= ([\d.]+)"/.exec(versions)[1];
  assert.equal([...wfText.matchAll(/tofu_version: "([\d.]+)"/g)].every((m) => m[1] === version), true);
  // The OCI CLI and every transitive dependency are locked by hash (a version pin leaves the dependencies open).
  const ociReq = read('infra/start/ci/oci-cli.requirements.txt');
  const installs = [...wfText.matchAll(/pip install(?:\\\n|[^\n])*/g)].map((m) => m[0]);
  assert.equal(installs.length, 2, 'one install per job');
  for (const i of installs) {
    assert.match(i, /--require-hashes/);
    assert.match(i, /--only-binary=:all:/);
    assert.match(i, /-r infra\/start\/ci\/oci-cli\.requirements\.txt/);
    assert.doesNotMatch(i, /--user|oci-cli==/);
  }
  const pins = code(ociReq).split(/\n(?=\S)/).filter((b) => b.trim());
  assert.ok(pins.length > 10, 'the transitive dependencies are in the lock');
  for (const b of pins) assert.match(b, /^[a-z0-9._-]+==[\w.]+ \\\n\s+--hash=sha256:[0-9a-f]{64}\s*$/, b.split('\n')[0]);
  assert.match(ociReq, /^oci-cli==\d+\.\d+\.\d+ /m);
  // aiohttp needs typing_extensions (its `>=4.4` is not a pin, so `--require-hashes` fails the plan job without it).
  assert.match(ociReq, /^typing-extensions==\d+\.\d+\.\d+ /m, 'typing_extensions is locked');
  // The full closure is resolved online, without secrets, by the `infra` PR job through tools/infra-check/cli-lock-check.sh
  // (pip --dry-run --require-hashes --only-binary=:all:): the step and the flags must stay.
  const prText = read('.github/workflows/pr-checks.yml');
  assert.match(prText, /run: tools\/infra-check\/cli-lock-check\.sh/);
  const lockCheck = read('tools/infra-check/cli-lock-check.sh');
  assert.match(lockCheck, /--dry-run[^]*?--require-hashes --only-binary=:all:[^]*?--python-version 3\.12[^]*?-r infra\/start\/ci\/oci-cli\.requirements\.txt/);
  for (const plat of ['manylinux2014_x86_64', 'manylinux_2_17_x86_64', 'manylinux_2_28_x86_64']) assert.match(lockCheck, new RegExp(`--platform ${plat}`));
  assert.doesNotMatch(wfText, /\$\{\{\s*github\.event\.inputs/, 'inputs only through inputs.*, in conditions');
});

test('CICD-12: the pull request pipeline has no cloud access', () => {
  const pr = read('.github/workflows/pr-checks.yml');
  const infra = /^  infra:\n([^]*?)(?=^  [a-z0-9-]+:\n|(?![^]))/m.exec(pr)?.[1] ?? '';
  assert.ok(infra.length > 0);
  assert.doesNotMatch(infra, /secrets\.|id-token|environment:|oci |OCI_|tofu[^\n]*(plan|apply)/, 'validate only');
  assert.match(infra, /init -backend=false/);
});

test('C2: the script takes everything from the environment of one step and checks it first', () => {
  assert.match(script, /^set -euo pipefail$/m);
  assert.match(script, /case "\$mode" in plan \| apply\)/);
  for (const v of ['OCI_EXCHANGE_CLIENT_SECRET', 'OCI_STATE_SECRET_KEY', 'OCI_STATE_PASSPHRASE_SECRET_ID', 'OCI_TENANCY_OCID']) {
    assert.match(script, new RegExp(`\\b${v}\\b`));
  }
  for (const v of ['OCI_SERVER_OCID', 'OCI_BUDGET_ALERT_RECIPIENTS']) {
    assert.doesNotMatch(script + wfText, new RegExp(`\\b${v}\\b`), `${v} belongs to the owner root (C2b), not to CI`);
  }
  assert.match(script, /add-mask::\$state_passphrase/);
  assert.match(script, /\$\{#state_passphrase\}" -ge 32/);
  assert.doesNotMatch(script, /\bset -x\b|\becho "?\$(state_passphrase|upst|jwt)|--debug/);
  assert.doesNotMatch(script, /ocid1\./, 'no OCID in the script');
});
