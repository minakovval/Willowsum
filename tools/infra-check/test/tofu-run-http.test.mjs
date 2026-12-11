// CICD-12 (release cloud C2), infra run 48652870517: tofu-run.sh names the HTTP call that failed and why, and never
// prints a token. Runs the real script with a fake `curl` first on PATH; synthetic values only, no network, no cloud.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';

const script = path.join(REPO_ROOT, 'infra/start/ci/tofu-run.sh');
const SECRET = 'SHOULD-NOT-PRINT';
const FAKE_CURL = `#!/usr/bin/env bash
# fake curl: the call is told apart by its URL; answers by environment FAKE_<STEP>_CODE / FAKE_<STEP>_BODY.
out=""; fmt=""; url=""
while [ $# -gt 0 ]; do
  case "$1" in -o) out="$2"; shift ;; -w) fmt="$2"; shift ;; http*) url="$1" ;; esac
  shift
done
[ ! -t 0 ] && cat >/dev/null
case "$url" in */oauth2/v1/token) step=EXCHANGE ;; *) step=OIDC ;; esac
code="FAKE_\${step}_CODE"; body="FAKE_\${step}_BODY"
printf '%s' "\${!body}" >"$out"
[ "\${!code}" = FAIL ] && { echo "curl: (6) Could not resolve host: fake" >&2; exit 6; }
printf '%s' "\${!code}"
`;

function run(env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tofu-run-http-'));
  try {
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.writeFileSync(path.join(dir, 'bin/curl'), FAKE_CURL, { mode: 0o755 });
    const r = spawnSync('bash', [script, 'plan'], {
      encoding: 'utf8',
      env: {
        PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`,
        HOME: dir,
        OCI_DOMAIN_URL: 'https://idcs.example.test',
        OCI_REGION: 'region-x',
        OCI_EXCHANGE_CLIENT_ID: 'client-id',
        OCI_EXCHANGE_CLIENT_SECRET: 'client-secret-value',
        OCI_STATE_ACCESS_KEY: 'a',
        OCI_STATE_SECRET_KEY: 'b',
        OCI_STATE_PASSPHRASE_SECRET_ID: 'c',
        OCI_TENANCY_OCID: 'd',
        ACTIONS_ID_TOKEN_REQUEST_URL: 'https://token.example.test/req?x=1',
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-token-value',
        ...env,
      },
    });
    return { ...r, all: `${r.stdout}\n${r.stderr}` };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const oidcOk = { FAKE_OIDC_CODE: '200', FAKE_OIDC_BODY: `{"value":"synthetic-jwt"}` };

test('CICD-12: the exchange answers 401 — the label, the HTTP code and the OAuth error fields are printed, no token', () => {
  const r = run({
    ...oidcOk,
    FAKE_EXCHANGE_CODE: '401',
    FAKE_EXCHANGE_BODY: JSON.stringify({ error: 'invalid_client', error_description: 'Client authentication failed', access_token: SECRET }),
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /^::group::UPST exchange$/m);
  assert.match(r.stdout, /^::error::UPST exchange failed: HTTP 401$/m);
  assert.match(r.stdout, /^ {2}error: invalid_client$/m);
  assert.match(r.stdout, /^ {2}error_description: Client authentication failed$/m);
  assert.ok(!r.all.includes(SECRET), 'no token-like value in the output');
  assert.ok(!r.all.includes('client-secret-value'), 'no client secret in the output');
  assert.ok(!r.all.includes('request-token-value'));
});

test('CICD-12: an exchange body that is not JSON, or has a control character in the description, prints only the code and a safe line', () => {
  const html = run({ ...oidcOk, FAKE_EXCHANGE_CODE: '502', FAKE_EXCHANGE_BODY: `<html>${SECRET}</html>` });
  assert.notEqual(html.status, 0);
  assert.match(html.stdout, /^::error::UPST exchange failed: HTTP 502$/m);
  assert.ok(!html.all.includes(SECRET));
  const inj = run({
    ...oidcOk,
    FAKE_EXCHANGE_CODE: '400',
    FAKE_EXCHANGE_BODY: JSON.stringify({ error: 'bad', error_description: 'x\n::error::injected' }),
  });
  assert.doesNotMatch(inj.stdout, /^::error::injected/m, 'a newline in the description cannot start a workflow command');
});

test('CICD-12: the OIDC token request fails — its own label and code, the exchange is never tried', () => {
  const r = run({ FAKE_OIDC_CODE: '401', FAKE_OIDC_BODY: JSON.stringify({ message: 'denied', value: SECRET }) });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /^::group::OIDC token request$/m);
  assert.match(r.stdout, /^::error::OIDC token request failed: HTTP 401$/m);
  assert.doesNotMatch(r.stdout, /UPST exchange/);
  assert.ok(!r.all.includes(SECRET));
});

test('CICD-12: no HTTP answer at all (transport error) is a failure of the labelled step', () => {
  const r = run({ FAKE_OIDC_CODE: 'FAIL', FAKE_OIDC_BODY: '' });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /^::error::OIDC token request failed: HTTP no response$/m);
});

test('CICD-12: an empty OIDC token has its own error', () => {
  for (const body of ['{"value":""}', '{}', 'not json']) {
    const r = run({ FAKE_OIDC_CODE: '200', FAKE_OIDC_BODY: body });
    assert.notEqual(r.status, 0);
    assert.match(r.stdout, /^::error::OIDC token request returned an empty token \(HTTP 200\)$/m);
    assert.doesNotMatch(r.stdout, /UPST exchange/);
  }
});

test('CICD-12: a 200 exchange without a token is a failure too, and prints no body', () => {
  const r = run({ ...oidcOk, FAKE_EXCHANGE_CODE: '200', FAKE_EXCHANGE_BODY: '{"other":"' + SECRET + '"}' });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /^::error::UPST exchange returned no token \(HTTP 200\)$/m);
  assert.ok(!r.all.includes(SECRET));
});

test('CICD-12: the script never uses curl -f, -v or --trace (they hide the body or print headers)', () => {
  const code = fs.readFileSync(script, 'utf8').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  assert.doesNotMatch(code, /curl[^\n]*\s(-[a-zA-Z]*[fv][a-zA-Z]*|--fail\b|--verbose|--trace\S*)(\s|$)/);
});
