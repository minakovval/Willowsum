// CICD-12@cloud FR 12 (ADR-0016, variant (а); owner decision 2027-01-01): the server fetches the approved release
// itself. infra/server/fetch-release runs with a fake rclone (a local folder plays the bucket), a fake deploy and a key
// pair made here in the place of GitHub's. Nothing reaches a network, a cloud or a server.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';

const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const script = path.join(REPO_ROOT, 'infra/server/fetch-release');
const hasLibs = spawnSync('/usr/bin/python3', ['-I', '-c', 'import jwt, cryptography']).status === 0;
if (!hasLibs && process.env.CI) throw new Error('python3-jwt and python3-cryptography are needed (pr-checks.yml installs them)');
const opts = { skip: hasLibs ? false : 'no python3-jwt on this computer' };

const TAG = 'abcdef0';
const DIGEST = `sha256:${'0a'.repeat(32)}`;
const newKey = () => crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const github = newKey();
const other = newKey();
const KID = 'test-key-1';
const now = () => Math.floor(Date.now() / 1000);
const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
const audience = (action, tag, digest) => `willowsum-delivery/v1/${action}/${tag}/${digest || '-'}`;

const claims = (run, attempt, action, tag, digest) => ({
  iss: 'https://token.actions.githubusercontent.com',
  aud: audience(action, tag, digest),
  sub: 'repo:minakovval@228886988/Willowsum@1442070009:environment:production-deploy',
  repository: 'minakovval/Willowsum', repository_id: '1442070009', repository_owner_id: '228886988',
  ref: 'refs/heads/main', event_name: 'workflow_dispatch', environment: 'production-deploy',
  workflow_ref: 'minakovval/Willowsum/.github/workflows/delivery.yml@refs/heads/main',
  actor: 'minakovval', run_id: String(run), run_attempt: String(attempt),
  iat: now(), nbf: now() - 5, exp: now() + 300,
});

function sign(payload, { header = {}, key = github.privateKey, signature } = {}) {
  const head = { typ: 'JWT', alg: 'RS256', kid: KID, ...header };
  const data = `${b64(head)}.${b64(payload)}`;
  let sig = signature;
  if (sig === undefined) {
    sig = head.alg === 'none' ? '' : head.alg === 'HS256'
      ? crypto.createHmac('sha256', github.publicKey.export({ type: 'spki', format: 'pem' })).update(data).digest('base64url')
      : crypto.sign('sha256', Buffer.from(data), key).toString('base64url');
  }
  return `${data}.${sig}`;
}

/** A request object; `claim` changes the token's claims, `body` the object itself. */
function request({ run = 100, attempt = 1, action = 'release', tag = TAG, digest = action === 'release' ? DIGEST : '', claim = {}, token = {}, body = {} } = {}) {
  const payload = { ...claims(run, attempt, action, tag, digest), ...claim };
  for (const k of Object.keys(payload)) if (payload[k] === undefined) delete payload[k];
  return { name: `${run}-${attempt}.json`, text: JSON.stringify({ version: 1, action, tag, digest, token: sign(payload, token), ...body }) };
}

function server() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-release-'));
  const p = (...x) => path.join(dir, ...x);
  fs.mkdirSync(p('bucket', 'requests'), { recursive: true });
  fs.mkdirSync(p('bucket', 'results'));
  fs.writeFileSync(p('delivery.env'), 'WS_DELIVERY_BUCKET=willowsum-test-delivery\nWS_DELIVERY_REGION=eu-test-1\nWS_DELIVERY_NAMESPACE=synthetic\n');
  const jwk = { ...github.publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256', use: 'sig' };
  fs.writeFileSync(p('jwks.json'), JSON.stringify({ keys: [jwk] }));
  fs.writeFileSync(p('rclone'), `#!/usr/bin/env bash
set -eu
echo "$*" >>"${p('rclone.calls')}"
[ ! -e "${p('down')}" ] || { echo "dial tcp: secret-endpoint unreachable" >&2; exit 1; }
cmd="$1"; shift
loc() { local r="\${1#:oracleobjectstorage:willowsum-test-delivery/}"; [ "$r" != "$1" ] || exit 9; printf '%s/%s' "${p('bucket')}" "$r"; }
case "$cmd" in
  lsf) t="$(loc "$1")"; if [ -f "$t" ]; then basename "$t"; elif [ -d "$t" ]; then for f in "$t"/*; do [ -f "$f" ] && printf '%s\\t%s\\n' "$(wc -c <"$f" | tr -d ' ')" "$(basename "$f")"; done; true; fi ;;
  cat) head -c "$3" "$(loc "$1")" ;;
  copyto) [ ! -e "${p('put-fails')}" ] || exit 1; t="$(loc "$2")"; [ ! -e "$t" ] || { echo "immutable file modified" >&2; exit 1; }; cp "$1" "$t" ;;
  *) exit 9 ;;
esac
`, { mode: 0o755 });
  fs.writeFileSync(p('deploy'), `#!/usr/bin/env bash
printf '%s\\n' "$#" "$@" >>"${p('deploy.calls')}"
cp "${p('state', 'state.json')}" "${p('state-at-deploy.json')}"
[ ! -e "${p('crash')}" ] || { kill -9 "$PPID"; exit 0; }
echo "== PRIVATE-OUTPUT password=hunter2 10.0.0.1"
echo "ERROR: something with SECRET" >&2
[ ! -e "${p('journal')}" ] || cat "${p('journal')}"
[ ! -e "${p('fail')}" ] || exit 1
`, { mode: 0o755 });
  const s = {
    dir, p,
    put: ({ name, text }) => fs.writeFileSync(p('bucket', 'requests', name), text),
    run: (env = {}) => spawnSync(script, [], {
      env: { PATH: process.env.PATH, WS_DELIVERY_ENV: p('delivery.env'), WS_DELIVERY_STATE: p('state'), WS_RCLONE: p('rclone'), WS_DEPLOY: p('deploy'), WS_DELIVERY_JWKS_FILE: p('jwks.json'), ...env },
      encoding: 'utf8', timeout: 60000,
    }),
    result: (name) => (fs.existsSync(p('bucket', 'results', name)) ? JSON.parse(fs.readFileSync(p('bucket', 'results', name), 'utf8')) : null),
    deploys: () => (fs.existsSync(p('deploy.calls')) ? fs.readFileSync(p('deploy.calls'), 'utf8') : ''),
    done: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
  return s;
}
const ok = (r) => assert.equal(r.status, 0, `${r.stderr}\n${r.stdout}`);
const JOURNAL = `2027-01-01T10:00:00Z action=release tag=${TAG} digest=${DIGEST} previous=1234567 restore=rp_1 smoke=ok seconds=42 result=ok`;

test('CICD-12@cloud FR 12: an approved release is fetched, run as `deploy <tag> <digest>` once and answered with state, exit code and the journal line only', opts, () => {
  const s = server();
  fs.writeFileSync(s.p('journal'), `== release journal: old line\n== release journal: ${JOURNAL}\n`);
  s.put(request());
  const r = s.run();
  ok(r);
  assert.equal(s.deploys(), `2\n${TAG}\n${DIGEST}\n`);
  assert.deepEqual(s.result('100-1.json'), { version: 1, request: '100-1.json', state: 'succeeded', exit_code: 0, reason: '', journal: JOURNAL });
  assert.match(r.stdout, /PRIVATE-OUTPUT password=hunter2/, 'the full output stays in the journal of the server');
  assert.match(r.stdout, /ERROR: something with SECRET/);
  const atDeploy = JSON.parse(fs.readFileSync(s.p('state-at-deploy.json'), 'utf8'));
  assert.deepEqual(atDeploy.mark, [100, 1], 'the run is recorded before deploy starts');
  assert.equal(atDeploy.running, '100-1.json');
  assert.equal(fs.statSync(s.p('state')).mode & 0o077, 0);
  assert.equal(fs.statSync(s.p('state', 'state.json')).mode & 0o077, 0);
  ok(s.run());
  assert.equal(s.deploys(), `2\n${TAG}\n${DIGEST}\n`, 'the same request is never run twice');
  s.done();
});

test('CICD-08@cloud FR 3: an approved rollback is run as `deploy rollback <tag>`; a journal line of another form is not handed on', opts, () => {
  const s = server();
  fs.writeFileSync(s.p('journal'), '== release journal: 2027-01-01T10:00:00Z $(id) `x`\n');
  s.put(request({ action: 'rollback' }));
  ok(s.run());
  assert.equal(s.deploys(), `2\nrollback\n${TAG}\n`);
  assert.deepEqual(s.result('100-1.json'), { version: 1, request: '100-1.json', state: 'succeeded', exit_code: 0, reason: '', journal: '' });
  s.done();
});

test('CICD-12@cloud FR 12: a failed delivery answers «failed» with the exit code, and nothing of the output', opts, () => {
  const s = server();
  fs.writeFileSync(s.p('fail'), '');
  s.put(request());
  ok(s.run());
  const raw = fs.readFileSync(s.p('bucket', 'results', '100-1.json'), 'utf8');
  assert.deepEqual(JSON.parse(raw), { version: 1, request: '100-1.json', state: 'failed', exit_code: 1, reason: '', journal: '' });
  assert.doesNotMatch(raw, /hunter2|SECRET|PRIVATE|eyJ/);
  s.done();
});

const BAD = {
  'a signature of another key': [{ token: { key: other.privateKey } }, 'bad-token'],
  'alg none': [{ token: { header: { alg: 'none' } } }, 'bad-token'],
  'alg HS256 with the public key as the secret': [{ token: { header: { alg: 'HS256' } } }, 'bad-token'],
  'an unknown kid': [{ token: { header: { kid: 'nope' } } }, 'unknown-key'],
  'no kid': [{ token: { header: { kid: undefined } } }, 'bad-token'],
  'another issuer': [{ claim: { iss: 'https://token.actions.example.com' } }, 'bad-claim'],
  'another repository': [{ claim: { repository: 'someone/Willowsum' } }, 'bad-claim'],
  'another repository id': [{ claim: { repository_id: '1' } }, 'bad-claim'],
  'another owner id': [{ claim: { repository_owner_id: '1' } }, 'bad-claim'],
  'another sub': [{ claim: { sub: 'repo:minakovval@228886988/Willowsum@1442070009:environment:production' } }, 'bad-claim'],
  'another branch': [{ claim: { ref: 'refs/heads/x' } }, 'bad-claim'],
  'another event': [{ claim: { event_name: 'push' } }, 'bad-claim'],
  'another environment': [{ claim: { environment: 'registry' } }, 'bad-claim'],
  'no environment': [{ claim: { environment: undefined } }, 'bad-claim'],
  'another workflow': [{ claim: { workflow_ref: 'minakovval/Willowsum/.github/workflows/image-build.yml@refs/heads/main' } }, 'bad-claim'],
  'another actor': [{ claim: { actor: 'dependabot[bot]' } }, 'bad-claim'],
  'another run id': [{ claim: { run_id: '99' } }, 'bad-claim'],
  'another attempt': [{ claim: { run_attempt: '2' } }, 'bad-claim'],
  'the audience of another tag': [{ claim: { aud: audience('release', '7654321', DIGEST) } }, 'bad-claim'],
  'the audience of a rollback': [{ claim: { aud: audience('rollback', TAG, '') } }, 'bad-claim'],
  'the audience of the Oracle exchange': [{ claim: { aud: 'https://idcs-0.identity.oraclecloud.com' } }, 'bad-claim'],
  'a list of audiences': [{ claim: { aud: [audience('release', TAG, DIGEST), 'x'] } }, 'bad-claim'],
  'an expired token': [{ claim: { iat: now() - 900, nbf: now() - 900, exp: now() - 120 } }, 'expired'],
  'a token not valid yet': [{ claim: { nbf: now() + 600 } }, 'bad-token'],
  'a token issued in the future': [{ claim: { iat: now() + 600 } }, 'bad-token'],
  'no exp': [{ claim: { exp: undefined } }, 'bad-token'],
  'an unknown field': [{ body: { command: 'id' } }, 'bad-request'],
  'another version': [{ body: { version: 2 } }, 'bad-request'],
  'version true': [{ body: { version: true } }, 'bad-request'],
  'another action': [{ body: { action: 'shell' } }, 'bad-request'],
  'a tag with a command': [{ body: { tag: `${TAG};id` } }, 'bad-request'],
  'a short digest': [{ body: { digest: 'sha256:00' } }, 'bad-request'],
  'a rollback with a digest': [{ action: 'rollback', digest: DIGEST }, 'bad-request'],
  'a digest that is not the signed one': [{ body: { digest: `sha256:${'b'.repeat(64)}` } }, 'bad-claim'],
  'a token that is not a string': [{ body: { token: 5 } }, 'bad-request'],
};

test('CICD-12@cloud FR 12: any doubt about the request or its token refuses it with a short fixed reason, and deploy never starts', opts, () => {
  for (const [what, [change, reason]] of Object.entries(BAD)) {
    const s = server();
    s.put(request(change));
    ok(s.run());
    assert.equal(s.deploys(), '', what);
    assert.deepEqual(s.result('100-1.json'), { version: 1, request: '100-1.json', state: 'refused', exit_code: null, reason, journal: '' }, what);
    s.done();
  }
});

test('CICD-12@cloud FR 12: broken JSON, a repeated key and an oversize object are refused; a name of another form is ignored', opts, () => {
  const good = request();
  for (const [what, text, reason] of [
    ['not JSON', '{"version":1', 'bad-request'],
    ['a list', '[1]', 'bad-request'],
    ['a repeated key', good.text.replace('"action":', `"tag":"7654321","action":`), 'bad-request'],
    ['too large', good.text + ' '.repeat(9000), 'too-large'],
  ]) {
    const s = server();
    s.put({ name: '100-1.json', text });
    ok(s.run());
    assert.equal(s.deploys(), '', what);
    assert.equal(s.result('100-1.json')?.reason, reason, what);
    s.done();
  }
  const s = server();
  for (const name of ['latest.json', '0-1.json', '100.json', '100-1.json.bak', '100-1;id.json']) s.put({ name, text: good.text });
  ok(s.run());
  assert.equal(s.deploys(), '');
  assert.deepEqual(fs.readdirSync(s.p('bucket', 'results')), []);
  s.done();
});

test('CICD-12@cloud FR 12: only a newer run is accepted — a replayed, copied or older request never runs, also after a later one', opts, () => {
  const s = server();
  const first = request({ run: 200 });
  s.put(first);
  ok(s.run());
  // The same token under a new name: the run id in it is not the name.
  s.put({ name: '201-1.json', text: first.text });
  s.put(request({ run: 150 }));
  s.put(request({ run: 200, attempt: 2 }));
  ok(s.run());
  ok(s.run());
  assert.equal(s.result('201-1.json').reason, 'bad-claim');
  assert.equal(s.result('150-1.json').reason, 'stale');
  assert.equal(s.result('200-2.json').state, 'succeeded', 'a re-run of the same run is newer');
  assert.equal(s.deploys(), `2\n${TAG}\n${DIGEST}\n`.repeat(2));
  s.done();
});

test('CICD-12@cloud FR 12: of two waiting requests only the newest runs; a forged request with a huge number does not block a genuine one', opts, () => {
  const s = server();
  s.put(request({ run: 300, tag: '1111111' }));
  s.put(request({ run: 301 }));
  s.put({ name: '99999999999999999999-1.json', text: 'junk' });
  ok(s.run());
  assert.equal(s.deploys(), `2\n${TAG}\n${DIGEST}\n`);
  ok(s.run());
  assert.equal(s.result('99999999999999999999-1.json').state, 'refused');
  assert.equal(s.result('300-1.json').reason, 'stale');
  assert.equal(s.deploys(), `2\n${TAG}\n${DIGEST}\n`);
  s.done();
});

test('CICD-12@cloud FR 12: a crash between the state write and the result never repeats the delivery; the next run answers «interrupted»', opts, () => {
  const s = server();
  fs.writeFileSync(s.p('crash'), '');
  s.put(request());
  assert.notEqual(s.run().status, 0);
  fs.rmSync(s.p('crash'));
  ok(s.run());
  assert.equal(s.deploys(), `2\n${TAG}\n${DIGEST}\n`, 'not run again');
  assert.deepEqual(s.result('100-1.json'), { version: 1, request: '100-1.json', state: 'interrupted', exit_code: null, reason: 'interrupted', journal: '' });
  s.done();
});

test('CICD-12@cloud FR 12: an unreachable bucket is logged once in one short line and tried again; a result that could not be sent is sent later', opts, () => {
  const s = server();
  s.put(request());
  fs.writeFileSync(s.p('down'), '');
  const first = s.run();
  ok(first);
  assert.equal(first.stdout.trim(), 'fetch-release: the delivery bucket cannot be listed; trying again later');
  assert.doesNotMatch(first.stdout + first.stderr, /secret-endpoint/);
  const second = s.run();
  ok(second);
  assert.equal(second.stdout + second.stderr, '');
  fs.rmSync(s.p('down'));
  fs.writeFileSync(s.p('put-fails'), '');
  ok(s.run());
  assert.equal(s.deploys(), `2\n${TAG}\n${DIGEST}\n`);
  assert.equal(s.result('100-1.json'), null);
  fs.rmSync(s.p('put-fails'));
  ok(s.run());
  assert.equal(s.result('100-1.json').state, 'succeeded');
  assert.equal(s.deploys(), `2\n${TAG}\n${DIGEST}\n`);
  s.done();
});

test('CICD-12@cloud FR 12: without the keys of GitHub nothing runs; the request waits until they can be read, an expired one is then refused', opts, () => {
  const s = server();
  s.put(request());
  fs.renameSync(s.p('jwks.json'), s.p('jwks.off'));
  ok(s.run());
  assert.equal(s.deploys(), '');
  assert.equal(s.result('100-1.json'), null);
  s.put(request({ run: 101, claim: { iat: now() - 900, nbf: now() - 900, exp: now() - 120 } }));
  ok(s.run());
  assert.equal(s.deploys(), '');
  assert.equal(s.result('101-1.json'), null);
  fs.renameSync(s.p('jwks.off'), s.p('jwks.json'));
  ok(s.run());
  assert.equal(s.result('101-1.json').reason, 'expired');
  assert.equal(s.result('100-1.json').state, 'succeeded');
  s.done();
});

test('CICD-12@cloud FR 12: without the configuration file, with an empty or malformed value or without rclone nothing happens; a broken state file fails closed', opts, () => {
  const s = server();
  s.put(request());
  for (const env of [{ WS_DELIVERY_ENV: s.p('none') }, { WS_RCLONE: s.p('none') }]) {
    const r = s.run(env);
    ok(r);
    assert.equal(r.stderr, '');
  }
  fs.writeFileSync(s.p('delivery.env'), 'WS_DELIVERY_BUCKET=willowsum-test-delivery\nWS_DELIVERY_REGION=eu-test-1\nWS_DELIVERY_NAMESPACE=\n');
  ok(s.run());
  assert.ok(!fs.existsSync(s.p('rclone.calls')));
  fs.writeFileSync(s.p('delivery.env'), 'WS_DELIVERY_BUCKET=willowsum-test-delivery\nWS_DELIVERY_REGION=eu-test-1\nWS_DELIVERY_NAMESPACE=synthetic\n');
  fs.mkdirSync(s.p('state'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(s.p('state', 'state.json'), '{"mark":');
  assert.equal(s.run().status, 1);
  assert.equal(s.deploys(), '');
  s.done();
});

test('CICD-12@cloud FR 12: configured but without rclone, one line says so, not one every minute', opts, () => {
  const s = server();
  const first = s.run({ WS_RCLONE: s.p('none') });
  ok(first);
  assert.match(first.stdout, /^fetch-release: \S+ is missing or not executable: [^\n]*setup-backup\.sh[^\n]*\n$/);
  const second = s.run({ WS_RCLONE: s.p('none') });
  ok(second);
  assert.equal(second.stdout + second.stderr, '');
  s.done();
});

test('CICD-12@cloud FR 12: the requests are listed as a folder, so that a run with nothing to do is one request to the storage', opts, () => {
  const s = server();
  ok(s.run());
  const calls = fs.readFileSync(s.p('rclone.calls'), 'utf8').trim().split('\n');
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^lsf :oracleobjectstorage:willowsum-test-delivery\/requests\/ /);
  s.done();
});

test('CICD-12@cloud FR 12: the pipeline waits longer than the fetch timer and the time limit of its service together', () => {
  const minutes = (text, re) => Number(re.exec(text)[1]);
  const service = minutes(read('infra/server/willowsum-fetch-release.service'), /^TimeoutStartSec=(\d+)min$/m) * 60;
  const timer = minutes(read('infra/server/willowsum-fetch-release.timer'), /^OnUnitInactiveSec=(\d+)s$/m);
  const workflow = read('.github/workflows/delivery.yml');
  const deploy = workflow.slice(workflow.indexOf('\n  deploy:\n'), workflow.indexOf('\n  journal:\n'));
  const [, tries, pause] = /for _ in \$\(seq 1 (\d+)\); do\n\s+sleep (\d+)\n/.exec(deploy);
  const wait = Number(tries) * Number(pause);
  assert.ok(service + timer < wait, `${service} + ${timer} < ${wait}`);
  assert.ok(wait < minutes(deploy, /^ {4}timeout-minutes: (\d+)$/m) * 60, 'the job limit is longer than the wait');
});

test('CICD-12@cloud FR 12: the script talks to the bucket with the instance principal, never overwrites, and verifies with a maintained library and GitHub\'s fixed key address', () => {
  const text = read('infra/server/fetch-release');
  assert.match(text, /^#!\/usr\/bin\/python3 -I\n/);
  assert.ok(fs.statSync(script).mode & 0o111, 'executable in the repository');
  assert.match(text, /'--oos-provider', 'instance_principal_auth'/);
  assert.match(text, /'copyto', [^\n]*'--immutable'/);
  assert.doesNotMatch(text, /'(delete|deletefile|purge|sync|move|moveto)'/);
  assert.match(text, /^JWKS_URL = 'https:\/\/token\.actions\.githubusercontent\.com\/\.well-known\/jwks'$/m);
  assert.match(text, /algorithms=\['RS256'\]/);
  assert.match(text, /^import jwt$/m);
  assert.doesNotMatch(text, /shell=True|os\.system|verify_signature|'verify': False/);
  // The journal line has one form on both sides.
  const workflow = /journal_re='([^']+)'/.exec(read('.github/workflows/delivery.yml'))[1];
  assert.equal(/^JOURNAL_RE = r'([^']+)'$/m.exec(text)[1], workflow);
});

test('CICD-12@cloud FR 12: setup.sh installs the fetcher and its timer (about every minute, hardened), the libraries from the Ubuntu archive, and no delivery rule for the Run Command user', () => {
  const setup = read('infra/server/setup.sh');
  assert.match(setup, /apt-get install -y -qq python3-jwt python3-cryptography/);
  assert.match(setup, /install -o root -g root -m 0755 "\$here\/fetch-release" \/opt\/willowsum\/fetch-release$/m);
  assert.match(setup, /willowsum-fetch-release\.service willowsum-fetch-release\.timer/);
  assert.match(setup, /systemctl enable --now willowsum-fetch-release\.timer/);
  assert.match(setup, /\/etc\/willowsum\/delivery\.env/);
  assert.match(setup, /^rm -f \/etc\/sudoers\.d\/willowsum-deploy$/m);
  assert.doesNotMatch(setup, /^ocarun ALL=/m);
  const service = read('infra/server/willowsum-fetch-release.service');
  for (const line of ['Type=oneshot', 'ExecStart=/opt/willowsum/fetch-release', 'NoNewPrivileges=yes', 'PrivateTmp=yes', 'ProtectHome=yes', 'ProtectSystem=full', 'StateDirectory=willowsum-delivery', 'StateDirectoryMode=0700', 'TimeoutStartSec=20min', 'LogLevelMax=notice', 'SyslogLevel=notice'])
    assert.ok(service.split('\n').includes(line), line);
  assert.doesNotMatch(service, /^User=|^EnvironmentFile=/m);
  const timer = read('infra/server/willowsum-fetch-release.timer');
  assert.match(timer, /^OnUnitInactiveSec=60s$/m);
  assert.match(timer, /^OnBootSec=30s$/m);
  const example = read('infra/server/delivery.env.example');
  assert.match(example, /^WS_DELIVERY_BUCKET=willowsum-production-delivery$/m);
  assert.match(example, /^WS_DELIVERY_REGION=eu-madrid-3$/m);
  assert.match(example, /^WS_DELIVERY_NAMESPACE=$/m);
});
