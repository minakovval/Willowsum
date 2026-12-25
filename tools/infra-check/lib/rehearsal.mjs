// The rehearsal environment of release cloud C5f (CICD-05@cloud FR 4–FR6; scenarios 3 and 4 of release cloud): the
// REAL release part and the REAL journal line of infra/server/deploy run in a production-shaped setup built inside the
// CI runner: two API slots (HTTP servers that answer /health/live with the version of the image `.env` gives the slot),
// a front that follows the proxy route file per request (as Caddy does after a reload), the slot containers as files
// (`run/<service>`), a state directory with data that no step may touch, and a client that sends requests all the time.
// The front also serves `/version.json` from the web app folder the route names (C5), unpacked by the real script.
// Only `docker`, `sleep`, `systemd-run` and the `curl --resolve` of the site check are fakes (bash scripts below); nothing reaches a cloud, a registry, Docker or
// a database. Synthetic values only.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { REPO_ROOT } from './hcl.mjs';

export const REPO = 'xx.ocir.io/ns/willowsum/api';
export const deployText = fs.readFileSync(path.join(REPO_ROOT, 'infra/server/deploy'), 'utf8');
/** Releases of the rehearsal: tag (7 characters of the commit), the image digest and what the image says about itself. */
export const RELEASES = {
  v1: { tag: 'abc1234', digest: `sha256:${'0a'.repeat(32)}`, version: 'wave-9-1-gabc1234', commit: 'abc1234'.padEnd(40, '1') },
  v2: { tag: 'abcdef0', digest: `sha256:${'0b'.repeat(32)}`, version: 'wave-9-2-gabcdef0', commit: 'abcdef0'.padEnd(40, '2') },
};
const byDigest = Object.fromEntries(Object.values(RELEASES).map((r) => [r.digest, r]));

const FAKE_DOCKER = `#!/usr/bin/env bash
printf '%s\\n' "$*" >>"$T/log"
mkdir -p "$T/run" "$T/unhealthy"
case "$*" in
  "run --rm --network none "*" module-rules.json") echo '{"modules":{"accounts":{}}}' ;;
  *" up -d "*) for a in "$@"; do case "$a" in api-a|api-b|worker|scheduler) touch "$T/run/$a" ;; esac; done ;;
  *" stop "*) for a in "$@"; do case "$a" in api-a|api-b|worker|scheduler) rm -f "$T/run/$a" ;; esac; done ;;
  *" run "*restore-point.ts*) echo "restore point made" ;;
  *" run "*migrate.ts*) echo "migrated by $(grep '^WS_RELEASE_IMAGE=' "$T/app/.env")" >>"$T/data/schema" ;;
  *" run "*smoke.ts*)
    slot="$(printf '%s' "$*" | sed -n 's#.*http://api-\\([ab]\\):8080.*#\\1#p')"
    want="\${@: -1}"
    [ -z "$BREAK_OLD_SLOT" ] || touch "$T/unhealthy/api-$([ "$slot" = a ] && echo b || echo a)"
    [ -z "$FAIL_SMOKE" ] || exit 1
    # The same check as scripts/smoke.ts step 0 (the version), against the slot itself.
    curl -fsS "http://127.0.0.1:$(cat "$T/ports/$slot")/health/live" | grep -q "\\"commit\\":\\"$want" || exit 1 ;;
  "create --pull=never --network none "*) printf '%s' "\${@: -1}" >"$T/created"; echo cid-site ;;
  "cp cid-site:/app/site/. -") tar -cf - -C "$T/images/$(sed 's/.*@sha256://' "$T/created")" . ;;
  *" ps -q "*) echo "cid-\${@: -1}" ;;
  "inspect -f {{.State.Health.Status}} cid-api-"*) if [ -e "$T/unhealthy/\${4#cid-}" ]; then echo unhealthy; else echo healthy; fi ;;
  "inspect -f {{.State.Running}} cid-"*) if [ -e "$T/run/\${4#cid-}" ]; then echo true; else echo false; fi ;;
esac
exit 0
`;
// The sleeps are added up (the pauses of the real run: the grace of the old slot, the roles' settling), then only a short one is slept.
const FAKE_SLEEP = `#!/bin/sh
printf '%s\\n' "$1" >>"$T/sleeps"
/bin/sleep 0.2
`;

const readIf = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

export async function createRehearsal() {
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'c5f-'));
  for (const d of ['bin', 'app', 'proxy/upstream', 'proxy/site', 'work', 'data', 'ports', 'run', 'unhealthy']) fs.mkdirSync(path.join(T, d), { recursive: true });
  for (const r of Object.values(RELEASES)) {
    const dir = path.join(T, 'images', r.digest.slice('sha256:'.length));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), '<html></html>\n');
    fs.writeFileSync(path.join(dir, 'version.json'), JSON.stringify({ version: r.version, commit: r.commit }));
  }
  const curl = execFileSync('bash', ['-c', 'command -v curl'], { encoding: 'utf8' }).trim();
  // The site check asks the public name through this server: the front answers it here.
  fs.writeFileSync(path.join(T, 'bin/curl'), `#!/usr/bin/env bash
case " $* " in *" --resolve "*) url="\${@: -1}"; exec ${curl} -fsS "http://127.0.0.1:$(cat "$T/ports/front")/\${url#https://*/}" ;; esac
exec ${curl} "$@"
`, { mode: 0o755 });
  fs.writeFileSync(path.join(T, 'bin/docker'), FAKE_DOCKER, { mode: 0o755 });
  fs.writeFileSync(path.join(T, 'bin/db-logins'), '#!/bin/sh\nprintf "db-logins %s\\n" "$*" >>"$T/log"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(T, 'bin/sleep'), FAKE_SLEEP, { mode: 0o755 });
  fs.writeFileSync(path.join(T, 'bin/systemd-run'), '#!/bin/sh\nprintf "systemd-run %s\\n" "$*" >>"$T/log"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(T, 'proxy/upstream/active.caddy'), 'handle @app {\n\trespond "Not deployed" 503\n}\nhandle {\n\timport placeholder\n}\n');
  fs.writeFileSync(path.join(T, 'data/record'), 'one synthetic record\n'); // data the application owns: no step may change it

  const servers = [];
  const slotImage = (slot) => {
    const m = readIf(path.join(T, 'app/.env')).match(new RegExp(`^WS_API_IMAGE_${slot.toUpperCase()}=.*@(sha256:[0-9a-f]{64})$`, 'm'));
    return m ? byDigest[m[1]] : undefined;
  };
  for (const slot of ['a', 'b']) {
    const server = http.createServer((req, res) => {
      const image = slotImage(slot);
      if (!fs.existsSync(path.join(T, 'run', `api-${slot}`)) || !image) return req.socket.destroy(); // a stopped container
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ status: 'live', version: image.version, commit: image.commit }));
    });
    servers.push(server);
    fs.writeFileSync(path.join(T, 'ports', slot), String(await listen(server)));
  }
  // The proxy: the route file is read per request, as after Caddy's graceful reload.
  const front = http.createServer((req, res) => {
    const route = readIf(path.join(T, 'proxy/upstream/active.caddy'));
    const slot = route.match(/^\treverse_proxy api-([ab]):8080/m)?.[1];
    if (req.url === '/' || req.url === '/version.json') { // the web app of the route, or the placeholder
      const site = route.match(/^\timport web ([0-9a-f]{64}) /m)?.[1];
      const file = site && path.join(T, 'proxy/site', site, req.url === '/' ? 'index.html' : 'version.json');
      if (!file || !fs.existsSync(file)) { res.statusCode = req.url === '/' && !site ? 200 : 404; return res.end('placeholder'); }
      return res.end(fs.readFileSync(file));
    }
    if (!slot) { res.statusCode = 503; return res.end('Not deployed'); }
    const up = http.request({ host: '127.0.0.1', port: Number(readIf(path.join(T, 'ports', slot))), path: req.url, agent: false }, (r) => {
      res.statusCode = r.statusCode ?? 502;
      r.pipe(res);
    });
    up.on('error', () => { res.statusCode = 502; res.end('bad gateway'); });
    up.end();
  });
  servers.push(front);
  const frontPort = await listen(front);
  fs.writeFileSync(path.join(T, 'ports/front'), String(frontPort));

  /** One request to the public address: `{ status, version, commit }`; status 0 = no answer. */
  const get = (p = '/health/live') => new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: frontPort, path: p, agent: false }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => { let j = {}; try { j = JSON.parse(body); } catch { /* not JSON */ } resolve({ ...j, status: res.statusCode }); });
    });
    req.on('error', () => resolve({ status: 0 }));
  });

  // The release part of the real script, with its real journal line (`record`); the rest is stubbed as in release-harness.mjs.
  const part = deployText.slice(deployText.indexOf('\ncompose() {'));
  const recordFn = deployText.slice(deployText.indexOf('record() {'), deployText.indexOf('journal_open=1'));

  /** Runs `deploy <tag> <digest>` or `deploy rollback <tag>` while a client asks the public address all the time. */
  async function run({ action = 'release', tag, digest = '', env = {} }) {
    const previous = readIf(path.join(T, 'app/current')).trim();
    const script = [
      'set -euo pipefail',
      `app='${T}/app'; proxy='${T}/proxy'; repo='${REPO}'; action='${action}'; tag='${tag}'; digest='${digest}'; previous='${previous}'; restore=''`,
      `journal="$app/releases.log"; prev_tag="\${previous%% *}"; smoke='-'; started="$(date +%s)"; recorded=''`,
      `say() { :; }; registry_login() { :; }; check_tag() { :; }; db_logins='${T}/bin/db-logins'; work='${T}/work'; site_cid=''`,
      recordFn,
      'die() { record "refused: $*"; exit 1; }',
      'alert() { printf "ALERT %s\\n" "$*" >>"$T/log"; }',
      part,
    ].join('\n');
    const errors = [];
    let sent = 0;
    let stop = false;
    const client = (async () => {
      while (!stop) {
        const r = await get();
        sent += 1;
        if (r.status !== 200) errors.push(r.status);
        await new Promise((r2) => setTimeout(r2, 3));
      }
    })();
    fs.rmSync(path.join(T, 'sleeps'), { force: true });
    const t0 = Date.now();
    const child = spawn('bash', ['-c', script], { env: { PATH: `${path.join(T, 'bin')}:${process.env.PATH}`, T, ...env }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000, killSignal: 'SIGKILL' });
    let err = '';
    child.stderr.on('data', (c) => (err += c));
    const status = await new Promise((resolve) => child.on('close', resolve));
    const wallSeconds = (Date.now() - t0) / 1000;
    stop = true;
    await client;
    const sleeps = readIf(path.join(T, 'sleeps')).split('\n').filter(Boolean).reduce((s, n) => s + Number(n), 0);
    const journal = readIf(path.join(T, 'app/releases.log')).trim().split('\n').filter(Boolean);
    return { status, err, sent, errors, wallSeconds, sleepSeconds: sleeps, modelledSeconds: wallSeconds + sleeps, lastJournal: journal.at(-1) ?? '', journal };
  }

  return {
    T, get, run,
    file: (rel) => readIf(path.join(T, rel)),
    route: () => readIf(path.join(T, 'proxy/upstream/active.caddy')),
    log: () => readIf(path.join(T, 'log')),
    async close() {
      await Promise.all(servers.map((s) => new Promise((resolve) => { s.closeAllConnections?.(); s.close(resolve); })));
      fs.rmSync(T, { recursive: true, force: true });
    },
  };
}
