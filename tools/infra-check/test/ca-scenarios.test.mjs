// Release cloud, row CA part 1 (docs/plans/release-cloud.md, acceptance scenarios 1, 2 and 5). The scenarios 3, 4 and 6 are
// already run as scenario tests in cicd05-rehearsal.test.mjs and c8b-ops-alert.test.mjs; sign-in, sign-out and the restart of the
// server process are in apps/api/test/ca-scenarios.it.test.ts. Static rules only: nothing here calls the cloud or a server. The
// scenario table itself is checked in tools/pr-rules/test/ca-acceptance-docs.test.mjs: the infra job reads nothing under docs/.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { REPO_ROOT, START_DIR, allBlocks, code, tfFiles } from '../lib/hcl.mjs';

const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const caddy = code(read('infra/server/Caddyfile'));
const proxyCompose = code(read('infra/server/compose.yaml'));
const appCompose = code(read('infra/server/compose.app.yaml'));
const setup = read('infra/server/setup.sh');
const deploy = read('infra/server/deploy');
const shell = (t) => t.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
/** The top-level `services:` entries of a compose file: name -> body. */
const services = (text) => {
  const body = /^services:\n([^]*?)(?=^\S)/m.exec(`${text}\n`)?.[1] ?? '';
  return [...body.matchAll(/^ {2}([a-z-]+):\n((?: {4,}.*\n|\s*\n)*)/gm)].map((m) => [m[1], m[2]]);
};

test('CA scenario 1: one public address; only ports 80 and 443 are published, so the address opens over HTTPS or redirects to it', () => {
  assert.match(proxyCompose, /ports:\s*\n\s*- "80:80"\s*\n\s*- "443:443"\s*\n(?!\s*- )/, 'exactly 80 and 443');
  assert.doesNotMatch(appCompose, /^\s*ports:/m, 'the app publishes no port: the proxy is the only way in');
  const sites = [...caddy.matchAll(/^([^\s#{][^\n{]*)\{\s*$/gm)].map((m) => m[1].trim()).filter((s) => !/^servers|^timeouts/.test(s));
  assert.deepEqual(sites, ['willowsum.mina.yachts'], 'one site, named by its host');
  assert.match(caddy, /@app path \/v1\/\* \/health\/live/, 'the API and the liveness probe are what the address serves');
});

test('CA scenario 1 (NFR-01@cloud FR 1): every answer of the site carries HSTS, also an error of the proxy and the API behind it', () => {
  // The header block is at site level: it is added to the answers of /healthz, the placeholder, /v1 and the proxy errors.
  const site = /willowsum\.mina\.yachts\s*\{([^]*)\n\}\s*$/.exec(caddy)?.[1] ?? '';
  const handles = [...site.matchAll(/^\s*handle[^\n]*\{/gm)].length;
  assert.ok(handles >= 3, 'the site has several routes');
  assert.equal([...site.matchAll(/Strict-Transport-Security/g)].length, 1, 'one header block for all of them');
  assert.doesNotMatch(site, /header\s*\{[^}]*defer/, 'no route-level override');
  assert.doesNotMatch(site, /header_down[^\n]*Strict-Transport-Security|-Strict-Transport-Security/, 'the upstream cannot strip or replace it');
});

test('CA scenario 2: no container holds data — the database is on the host, the app is read-only, and a restart loses nothing', () => {
  assert.doesNotMatch(appCompose + proxyCompose, /image:\s*(postgres|timescale|mariadb|mysql|redis)/i, 'no database in a container');
  const app = services(appCompose);
  assert.ok(app.length >= 5, 'api slots, worker, scheduler and the one-off steps are read');
  for (const [name, body] of app) assert.doesNotMatch(body, /^\s*volumes:/m, `${name}: no volume, nothing to lose or to mix up`);
  assert.match(appCompose, /read_only:\s*true/, 'the root file system of the app containers is read-only');
  assert.match(appCompose, /tmpfs:\s*\n\s*- \/tmp/, 'the only writable place is /tmp, gone with the container');
  // The proxy keeps only its certificates in named volumes (a lost one means a new certificate, not lost data).
  assert.deepEqual([...proxyCompose.matchAll(/^\s{2}(caddy_[a-z]+):\s*$/gm)].map((m) => m[1]), ['caddy_data', 'caddy_config']);
});

test('CA scenario 2: the long-running containers and Docker itself come back after a restart of the server', () => {
  assert.match(/^x-app: &app\n([^]*?)(?=^\S)/m.exec(appCompose)?.[1] ?? '', /restart:\s*unless-stopped/, 'the shared app settings restart a stopped container');
  for (const [name, body] of services(appCompose)) {
    if (/profiles:\s*\["release"\]/.test(body)) assert.match(body, /restart:\s*"no"/, `${name}: a one-off step never restarts by itself`);
    else {
      assert.match(body, /<<: \*(app|api)\b/, `${name} takes the shared settings`);
      assert.doesNotMatch(body, /restart:/, `${name} keeps the shared restart policy`);
    }
  }
  assert.match(proxyCompose, /restart:\s*unless-stopped/, 'the proxy restarts too');
  assert.match(setup, /systemctl enable --now docker\b/, 'Docker starts at boot');
  assert.match(setup, /\.\/compose\.yaml|compose.*up -d/, 'the proxy project is started by compose with the restart policy, not by hand');
});

test('CA scenario 2: neither a release nor the server setup removes volumes, networks of the data or the database', () => {
  for (const [name, text] of [['deploy', deploy], ['setup.sh', setup]]) {
    const body = shell(text);
    assert.doesNotMatch(body, /compose[^\n]*\bdown\b[^\n]*(-v\b|--volumes)|docker volume (rm|prune)|docker system prune|docker compose[^\n]*\bdown\b/, `${name} never takes the stack down with volumes`);
    assert.doesNotMatch(body, /DROP (DATABASE|SCHEMA)|dropdb|pg_dropcluster|rm -rf \/var\/lib\/postgresql/i, `${name} never drops data`);
  }
});

test('CA scenario 5 (CICD-07@cloud FR 2): the copy, its age check and the restore drill are timers of the server, started at install', () => {
  const dir = 'infra/server/backup';
  for (const unit of ['full', 'upload', 'files', 'health']) {
    const timer = read(`${dir}/willowsum-backup-${unit}.timer`);
    assert.match(timer, /^\[Install\]\s*\nWantedBy=timers\.target/m, `${unit}: the timer is wanted by timers.target`);
    // The check runs every 10 minutes and has no Persistent=: after a reboot the next run is at most 10 minutes away.
    if (unit !== 'health') assert.match(timer, /Persistent=true/, `${unit}: a run missed while the server was off is made up at boot`);
  }
  assert.match(read(`${dir}/setup-backup.sh`), /systemctl enable --now "\$t"/, 'the installer enables every timer it lists');
});

test('CA scenario 5 (CICD-07@cloud FR 3): the drill restores into a throwaway container of the same server, no second environment and no call to the cloud', () => {
  const drill = shell(read('infra/server/backup/restore-drill'));
  assert.match(drill, /"\$docker" run\b/, 'a container on this host');
  assert.doesNotMatch(drill, /\boci\b|ssh |scp |rsync [^\n]*@/, 'no other machine and no cloud call from the drill');
  assert.match(drill, /--network[ =]none/, 'the drill container has no network');
});

test('CA scenario 3 (CICD-07@cloud FR 4): one deployed environment, production — no staging root, values, workflow environment or server', () => {
  const names = tfFiles(START_DIR).map((f) => f.name);
  assert.ok(!names.some((n) => /staging/i.test(n)), 'no staging file in infra/start');
  assert.ok(!fs.readdirSync(path.join(START_DIR, 'env')).some((n) => /staging/i.test(n)), 'no staging values');
  for (const b of allBlocks(START_DIR).filter((x) => x.kind !== 'variable')) assert.doesNotMatch(`${b.labels.join(' ')} ${b.body}`, /\bstaging\b/i, `${b.kind} ${b.labels.join('.')}: no staging`);
  for (const f of fs.readdirSync(path.join(REPO_ROOT, '.github/workflows'))) {
    assert.doesNotMatch(read(`.github/workflows/${f}`), /^\s*environment:\s*['"]?staging/m, `${f}: no staging environment`);
  }
});

test('CA scenario 6 (CICD-07@cloud FR 5): no external «живий» check in the infrastructure code — the owner learns of a failure from the letters of the app and the server', () => {
  const all = allBlocks(START_DIR).map((b) => `${b.kind} ${b.labels.join(' ')}`).join('\n');
  assert.doesNotMatch(all, /oci_(healthchecks|apm_synthetics)|uptimerobot|statuscake|pingdom|betteruptime|cloudflare_(healthcheck|load_balancer_monitor)/i);
  assert.doesNotMatch(read('infra/server/Caddyfile') + appCompose, /uptimerobot|statuscake|pingdom|betteruptime/i);
});
