// CICD-07@cloud FR 3, issue #2180: the drill pulls its own image — `infra/server/backup/drill-image-pull`, called by
// restore-drill — with the delivery's login (instance principal), one pull by digest and a logout, and only when the
// image is not on the server. Fake curl, docker, rclone, psql, imds-guard and alert-send in temporary folders; the key
// pair, the certificate and the token canaries are made at run time. Nothing touches a cloud or a registry.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { after, test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';

const DIR = path.join(REPO_ROOT, 'infra/server/backup');
const DRILL = path.join(DIR, 'restore-drill');
const PULL = path.join(DIR, 'drill-image-pull');
const LIB = path.join(REPO_ROOT, 'infra/server/registry-login.sh'); // installed as /opt/willowsum/registry-login.sh
const REPO = 'xx.ocir.io/ns/willowsum/api';
const HEX = 'c'.repeat(64);
const IMAGE = `${REPO}@sha256:${HEX}`;
const SESSION = `canary-session-${crypto.randomUUID()}`;
const TOKEN = `canary-registry-${crypto.randomUUID()}`;

// The instance certificate of the fake metadata: made here, never committed.
const pki = fs.mkdtempSync(path.join(os.tmpdir(), 'pull-pki-'));
const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/OU=opc-tenant:ocid1.tenancy.oc1..synthetic',
  '-keyout', path.join(pki, 'key.pem'), '-out', path.join(pki, 'cert.pem')]);
assert.equal(made.status, 0, String(made.stderr));

const roots = [pki];
after(() => roots.forEach((r) => fs.rmSync(r, { recursive: true, force: true })));

// Headers arrive on stdin (-K -); only argv goes into the log.
const CURL = `#!/usr/bin/env bash
echo "CURL $*" >>"$FAKE_LOG"
out=""; url=""; cfg=0
while [ $# -gt 0 ]; do
  case "$1" in -o) out="$2"; shift ;; -K) cfg=1; shift ;; http*) url="$1" ;; esac
  shift
done
[ "$cfg" = 1 ] && cat >/dev/null
case "$url" in
  */identity/cert.pem|*/identity/intermediate.pem) cat "$FAKE_PKI/cert.pem" ;;
  */identity/key.pem) cat "$FAKE_PKI/key.pem" ;;
  */instance/canonicalRegionName) printf 'eu-madrid-3' ;;
  */v1/x509) if [ -n "$FAKE_SESSION_BODY" ]; then printf '%s' "$FAKE_SESSION_BODY" >"$out"; else printf '{"token":"%s"}' "$FAKE_SESSION" >"$out"; fi; printf '%s' "\${FAKE_SESSION_HTTP:-200}" ;;
  */20180419/docker/token) if [ -n "$FAKE_TOKEN_BODY" ]; then printf '%s' "$FAKE_TOKEN_BODY" >"$out"; else printf '{"token":"%s"}' "$FAKE_TOKEN" >"$out"; fi; printf '%s' "\${FAKE_TOKEN_HTTP:-200}" ;;
  *) exit 7 ;;
esac
`;
// login keeps the token in DOCKER_CONFIG, as the real client does.
const DOCKER = `#!/usr/bin/env bash
echo "DOCKER $*" >>"$FAKE_LOG"
case "$1" in
  image) [ "\${FAKE_PRESENT:-0}" = 1 ] || exit 1 ;;
  login)
    read -r got || true
    [ "$got" = "$FAKE_TOKEN" ] && echo "LOGIN-STDIN ok" >>"$FAKE_LOG"
    echo "CONFIG $DOCKER_CONFIG" >>"$FAKE_LOG"
    mkdir -p "$DOCKER_CONFIG"; printf '%s' "$got" >"$DOCKER_CONFIG/config.json"
    [ "\${FAKE_LOGIN_FAIL:-0}" = 0 ] || exit 1 ;;
  pull) sleep "\${FAKE_PULL_SLEEP:-0}"; [ "\${FAKE_PULL_FAIL:-0}" = 0 ] || exit 1; echo "$3" ;;
  logout) echo "LOGOUT-CONFIG $DOCKER_CONFIG" >>"$FAKE_LOG" ;;
  run)
    while [ $# -gt 0 ]; do [ "$1" = -v ] && vol="\${2%%:*}"; shift; done
    printf 'replay_epoch=1799999700\\norphan_postings=0\\nempty_entries=0\\ncache_mismatch=0\\nentries=1\\npostings=2\\naccounts=1\\n' >"$vol/result.env" ;;
  ps) exit 0 ;;
esac
`;
const RCLONE = `#!/usr/bin/env bash
echo "RCLONE $*" >>"$FAKE_LOG"
case "$1" in
  lsf) printf '20261220T021000Z/backup/willowsum/backup.info\\t2026-12-20 02:10:00\\n' ;;
  copy) mkdir -p "$3"; echo x >"$3/file" ;;
esac
`;
const logger = (name) => `#!/usr/bin/env bash\necho "${name} $*" >>"$FAKE_LOG"\n`;

function sandbox({ image = IMAGE, release = REPO } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pull-'));
  roots.push(root);
  const w = (rel, body, mode) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body, { mode });
  };
  w('bin/curl', CURL, 0o755);
  w('bin/docker', DOCKER, 0o755);
  w('bin/rclone', RCLONE, 0o755);
  w('bin/psql', '#!/usr/bin/env bash\necho "1 2 1"\n', 0o755);
  w('alert-send', logger('ALERT'), 0o755);
  w('imds-guard', logger('GUARD'), 0o755);
  w('inside', '#!/usr/bin/env bash\n', 0o755);
  w('cipher.conf', '[global]\n');
  if (release) w('app/release.conf', `WS_API_REPOSITORY=${release}\n`);
  w('backup.env', `WS_BACKUP_ENABLED=1\nWS_BACKUP_BUCKET=synthetic-backups\nWS_BACKUP_REGION=eu-madrid-3\nWS_BACKUP_NAMESPACE=synthns\nWS_DRILL_IMAGE=${image}\n`);
  fs.mkdirSync(path.join(root, 'tmp'));
  const env = (extra) => ({
    PATH: `${path.join(root, 'bin')}:${process.env.PATH}`,
    TMPDIR: path.join(root, 'tmp'),
    WS_APP_DIR: path.join(root, 'app'),
    WS_IMDS_GUARD: path.join(root, 'imds-guard'),
    WS_BACKUP_ENV: path.join(root, 'backup.env'),
    WS_DRILL_STATE: path.join(root, 'state'),
    WS_DRILL_PULL: PULL,
    WS_REGISTRY_LIB: LIB,
    WS_RCLONE: path.join(root, 'bin/rclone'),
    WS_ALERT_SEND: path.join(root, 'alert-send'),
    WS_DRILL_INSIDE: path.join(root, 'inside'),
    WS_DRILL_CIPHER: path.join(root, 'cipher.conf'),
    WS_DRILL_PGRUN: '',
    WS_DRILL_NOW: '1800000000',
    FAKE_LOG: path.join(root, 'log'),
    FAKE_PKI: pki,
    FAKE_SESSION: SESSION,
    FAKE_TOKEN: TOKEN,
    ...extra,
  });
  const drill = (extra) => spawnSync('bash', [DRILL], { encoding: 'utf8', env: env(extra) });
  const pull = (ref = image, extra) => spawnSync('bash', [PULL, ref], { encoding: 'utf8', env: env(extra) });
  const log = () => (fs.existsSync(path.join(root, 'log')) ? fs.readFileSync(path.join(root, 'log'), 'utf8').trim().split('\n') : []);
  const files = () => fs.readdirSync(root, { recursive: true }).map(String);
  // every file left behind, the fake binaries apart
  const leftText = () => files().filter((f) => fs.statSync(path.join(root, f)).isFile()).map((f) => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');
  return { root, w, drill, pull, log, files, leftText };
}

const registryCalls = (log) => log.filter((l) => /^(CURL|GUARD)|^DOCKER (login|pull|logout)/.test(l));
const at = (log, re) => log.findIndex((l) => re.test(l));
const clean = (s, r) => {
  const all = [r.stdout, r.stderr, s.leftText()].join('\n'); // the log (every argv) is one of the files
  assert.ok(!all.includes(TOKEN) && !all.includes(SESSION), 'a token is in the output, an argument or a file');
};

test('CICD-07@cloud FR 3: an absent image is pulled by its digest with the instance principal, then logout, before the copies', () => {
  const s = sandbox();
  const r = s.drill();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /result=ok step=done/);
  const log = s.log();
  const order = [/^GUARD/, /identity\/cert\.pem/, /auth\.eu-madrid-3\.oraclecloud\.com\/v1\/x509/, /https:\/\/xx\.ocir\.io\/20180419\/docker\/token/,
    /^DOCKER login --username BEARER_TOKEN --password-stdin xx\.ocir\.io$/, /^DOCKER pull -q /, /^DOCKER logout xx\.ocir\.io$/, /^RCLONE/, /^DOCKER run /].map((re) => at(log, re));
  assert.ok(order.every((n, i) => n >= 0 && (i === 0 || n > order[i - 1])), `${order}\n${log.join('\n')}`);
  assert.ok(log.includes(`DOCKER pull -q ${IMAGE}`));
  assert.ok(log.includes('LOGIN-STDIN ok'), 'the token goes by stdin');
  // the drill container is as isolated as before, and docker run never pulls on its own
  assert.match(log.find((l) => l.startsWith('DOCKER run')), /--pull never .*--network none --cap-drop ALL --security-opt no-new-privileges --read-only/);
  assert.match(log.find((l) => l.startsWith('DOCKER run')), / --user 999:999 /);
});

test('CICD-07@cloud FR 3: the token is in no argument, output or file; the login has its own DOCKER_CONFIG, logged out and removed — on a failure too', () => {
  for (const extra of [{}, { FAKE_PULL_FAIL: '1' }, { FAKE_LOGIN_FAIL: '1' }, { FAKE_TOKEN_HTTP: '401' }]) {
    for (const via of ['drill', 'pull']) {
      const s = sandbox();
      const r = via === 'drill' ? s.drill(extra) : s.pull(IMAGE, extra);
      assert.equal(r.status === 0, Object.keys(extra).length === 0, `${via} ${JSON.stringify(extra)} ${r.stderr}`);
      clean(s, r);
      const log = s.log();
      assert.ok(log.some((l) => l === 'DOCKER logout xx.ocir.io'), `no logout: ${via} ${JSON.stringify(extra)}`);
      const config = log.find((l) => l.startsWith('LOGOUT-CONFIG ')).split(' ')[1];
      assert.ok(config.startsWith(path.join(s.root, via === 'drill' ? 'state/login-' : 'tmp/')), config);
      assert.ok(!fs.existsSync(path.dirname(config)), 'the temporary folder is removed');
      assert.deepEqual(fs.readdirSync(path.join(s.root, 'tmp')), []);
    }
  }
});

test('CICD-07@cloud FR 3: an image already on the server means no login and no pull', () => {
  const s = sandbox();
  const r = s.drill({ FAKE_PRESENT: '1' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(registryCalls(s.log()), []);
  assert.ok(s.log().includes(`DOCKER image inspect ${IMAGE}`));
});

test('CICD-07@cloud FR 3: only a digest reference in the server\'s own API repository is accepted, refused before any login', () => {
  const refused = [
    `${REPO}:latest`,
    `sha256:${HEX}`, // no repository at all
    `${REPO}:drill-1-1`,
    `${REPO}@sha256:${'c'.repeat(63)}`,
    `${REPO}@sha256:${HEX} --all-tags`,
    `xx.ocir.io/ns/willowsum/other@sha256:${HEX}`,
    `xx.ocir.io/ns/willowsum/api-evil@sha256:${HEX}`,
    `evil.example.invalid/ns/willowsum/api@sha256:${HEX}`,
  ];
  for (const ref of refused) {
    const s = sandbox();
    // present on the server or not: the reference is refused first
    for (const present of ['0', '1']) {
      const r = s.pull(ref, { FAKE_PRESENT: present });
      assert.equal(r.status, 1, ref);
      assert.match(r.stderr, /in the server's API repository, pinned by digest/, ref);
    }
    assert.deepEqual(s.log(), [], ref);
  }
  for (const release of [null, 'example.invalid/api']) {
    const s = sandbox({ release });
    const r = s.pull();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /release\.conf/);
    assert.deepEqual(s.log(), []);
  }
  const s = sandbox({ image: `xx.ocir.io/ns/willowsum/other@sha256:${HEX}` });
  const r = s.drill();
  assert.equal(r.status, 1);
  assert.match(r.stdout, /result=failed step=image/);
  assert.deepEqual(registryCalls(s.log()), []);
});

test('CICD-07@cloud FR 3: a pull that fails is a failed drill with its reason and the letter, never ok, and nothing is downloaded', () => {
  for (const [extra, reason] of [
    [{ FAKE_PULL_FAIL: '1' }, /the pull of the drill image failed/],
    [{ FAKE_LOGIN_FAIL: '1' }, /the registry login failed/],
    [{ FAKE_SESSION_HTTP: '401' }, /instance principal session: HTTP 401/],
    [{ FAKE_TOKEN_HTTP: '403' }, /registry token: HTTP 403/],
  ]) {
    const s = sandbox();
    const r = s.drill(extra);
    assert.equal(r.status, 1, JSON.stringify(extra));
    assert.match(r.stderr, reason);
    assert.match(r.stdout, /^== restore drill: \S+ result=failed step=image$/m);
    assert.deepEqual(s.log().filter((l) => l.startsWith('ALERT')), ['ALERT drillfail=image']);
    assert.deepEqual(s.log().filter((l) => /^RCLONE|^DOCKER run/.test(l)), []);
    assert.ok(!fs.existsSync(path.join(s.root, 'state/last-success')));
    assert.deepEqual(fs.readdirSync(path.join(s.root, 'state')).filter((n) => /^(drill|login)-/.test(n)), []);
  }
});

test('CICD-07@cloud FR 3: a pull that hangs is cut off by the time limit, logged out, and the drill fails', () => {
  const s = sandbox();
  const started = Date.now();
  const r = s.drill({ FAKE_PULL_SLEEP: '60', WS_DRILL_PULL_TIMEOUT: '5' });
  assert.ok(Date.now() - started < 40_000);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /result=failed step=image/);
  assert.ok(s.log().includes('DOCKER logout xx.ocir.io'), 'logout on a kill too');
  assert.deepEqual(fs.readdirSync(path.join(s.root, 'state')).filter((n) => n.startsWith('login-')), []);
  clean(s, r);
});

test('CICD-07@cloud FR 3: a login folder left by a killed run is removed by the next one', () => {
  const s = sandbox();
  s.w('state/login-old/x/registry.token', 'synthetic');
  const r = s.drill({ FAKE_PRESENT: '1' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(path.join(s.root, 'state/login-old')));
});

test('CICD-07@cloud FR 3, #2191: an instance certificate with no tenancy stops the login with its reason, before anything is sent', () => {
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'pull-pki-'));
  roots.push(other);
  const r0 = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/OU=synthetic',
    '-keyout', path.join(other, 'key.pem'), '-out', path.join(other, 'cert.pem')]);
  assert.equal(r0.status, 0, String(r0.stderr));
  const s = sandbox();
  const r = s.pull(IMAGE, { FAKE_PKI: other });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^drill-image-pull: ERROR: no tenancy in the instance certificate$/m);
  assert.deepEqual(s.log().filter((l) => /v1\/x509|docker\/token|^DOCKER (login|pull)/.test(l)), []);
});

test('CICD-07@cloud FR 3, #2191: an answer that is not JSON stops the login with the step that got no token, and nothing is pulled', () => {
  for (const [extra, reason] of [
    [{ FAKE_SESSION_BODY: '<html>bad gateway</html>' }, /^drill-image-pull: ERROR: instance principal session: no token$/m],
    [{ FAKE_TOKEN_BODY: '<html>bad gateway</html>' }, /^drill-image-pull: ERROR: registry token: empty$/m],
  ]) {
    const s = sandbox();
    const r = s.pull(IMAGE, extra);
    assert.equal(r.status, 1, JSON.stringify(extra));
    assert.match(r.stderr, reason);
    assert.deepEqual(s.log().filter((l) => /^DOCKER (login|pull)/.test(l)), []);
    clean(s, r);
  }
});

test('CICD-07@cloud FR 3, #2191: without the shared login file the pull fails with what to run again, before any call', () => {
  const s = sandbox();
  for (const present of ['0', '1']) {
    const r = s.pull(IMAGE, { WS_REGISTRY_LIB: path.join(s.root, 'no-such-file'), FAKE_PRESENT: present });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^drill-image-pull: ERROR: missing \S+: copy the whole infra\/server folder and run setup\.sh and setup-backup\.sh again$/m);
  }
  assert.deepEqual(s.log(), []);
});

test('CICD-07@cloud FR 3: every network call has a time limit (docker pull: the one restore-drill gives the step), and setup installs the script for root only', () => {
  const text = [PULL, LIB].map((f) => fs.readFileSync(f, 'utf8')).join('\n').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  const curls = text.split('\n').filter((l) => /(^|\| |\s)curl /.test(l));
  assert.equal(curls.length, 3);
  for (const l of curls) assert.match(l, /curl [^\n]*--max-time \d+/);
  for (const cmd of ['logout', 'image']) assert.match(text, new RegExp(`timeout -k \\d+ \\d+ "\\$docker" ${cmd}`));
  assert.match(text, /timeout -k \d+ \d+ "\$\{registry_docker:-docker\}" login/);
  assert.match(fs.readFileSync(DRILL, 'utf8'), /timeout -k 30 "\$pull_wait" "\$pull" "\$image"/);
  const setup = fs.readFileSync(path.join(DIR, 'setup-backup.sh'), 'utf8');
  assert.match(setup, /for p in restore-drill restore-drill-inside drill-image-pull; do/);
  assert.match(setup, /install -o root -g root -m 0644 "\$here\/\.\.\/registry-login\.sh" \/opt\/willowsum\/registry-login\.sh$/m);
  assert.doesNotMatch(setup, /NOPASSWD: [^\n]*drill-image-pull/);
});
