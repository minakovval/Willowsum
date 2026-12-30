// Release cloud, row CA part 1 (docs/plans/release-cloud.md, acceptance scenarios 1, 2 and 5). The scenarios 3, 4 and 6 are
// already run as scenario tests in cicd05-rehearsal.test.mjs and c8b-ops-alert.test.mjs; sign-in, sign-out and the restart of the
// server process are in apps/api/test/ca-scenarios.it.test.ts. Static rules only: nothing here calls the cloud or a server. The
// scenario table itself is checked in tools/pr-rules/test/ca-acceptance-docs.test.mjs: the infra job reads nothing under docs/.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { OWNER_DIR, REPO_ROOT, START_DIR, allBlocks, code, tfFiles } from '../lib/hcl.mjs';

/** Every OpenTofu root of the repository: start (CI), start-owner (owner) and edge (Cloudflare). */
const ROOTS = [START_DIR, OWNER_DIR, path.join(REPO_ROOT, 'infra/edge')];

const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
/** The app address, from the brand source (DS-02). */
const HOST = JSON.parse(read('brand/brand.json')).appHost;
const HOST_RE = HOST.replaceAll('.', '\\.');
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
  const sites = [...caddy.matchAll(/^([^\s#{][^\n{]*)\{\s*$/gm)].map((m) => m[1].trim()).filter((s) => !/^servers|^timeouts|^\([a-z]+\)$/.test(s)); // `(name)` defines a snippet, not a site
  assert.deepEqual(sites, [HOST], 'one site, named by its host');
  assert.match(caddy, /@app path \/v1\/\* \/health\/live/, 'the API and the liveness probe are what the address serves');
});

test('CA scenario 1 (NFR-01@cloud FR 1): every answer of the site carries HSTS, also an error of the proxy and the API behind it', () => {
  // The header block is at site level: it is added to the answers of /healthz, the placeholder, /v1 and the proxy errors.
  const site = new RegExp(`${HOST_RE}\\s*\\{([^]*)\\n\\}\\s*$`).exec(caddy)?.[1] ?? '';
  assert.match(site, /^\thandle \/healthz \{/m, 'the site has its own route');
  assert.match(site, /^\timport \/etc\/caddy\/upstream\/active\.caddy$/m, 'and the routes of the API and the web app (C5)');
  assert.equal([...caddy.matchAll(/Strict-Transport-Security/g)].length, 1, 'one header block for all of them, the web app snippet included');
  const hsts = /Strict-Transport-Security\s+"max-age=(\d+); includeSubDomains"/.exec(site);
  assert.ok(hsts && Number(hsts[1]) >= 31536000, 'HSTS for at least one year, subdomains included');
  assert.match(site, /^\theader \{[^}]*Strict-Transport-Security/m, 'that block is at site level, not inside one route');
  assert.doesNotMatch(site, /header\s*\{[^}]*defer/, 'no route-level override');
  assert.doesNotMatch(site, /header_down[^\n]*Strict-Transport-Security|-Strict-Transport-Security/, 'the upstream cannot strip or replace it');
});

test('CA scenario 2: no container holds data — the database is on the host, the app is read-only, and a restart loses nothing', () => {
  // Every image of the app project is the released API image by digest, the proxy's is Caddy: no database, cache or
  // other store can come in under any registry prefix (docker.io/library/postgres, ghcr.io/…/redis).
  const images = (text) => [...text.matchAll(/^\s*image:\s*(\S+)/gm)].map((m) => m[1]);
  for (const image of images(appCompose)) assert.match(image, /^\$\{WS_[A-Z_]+:\?/, `${image}: only the released API image`);
  assert.deepEqual(images(proxyCompose).map((i) => i.split(':')[0]), ['caddy'], 'the proxy project runs Caddy only');
  const app = services(appCompose);
  assert.ok(app.length >= 5, 'api slots, worker, scheduler and the one-off steps are read');
  // No volume anywhere in the app project: neither in a service nor in the shared settings x-app / x-api it merges.
  assert.doesNotMatch(appCompose, /^\s*volumes:/m, 'the app project mounts nothing, nothing to lose or to mix up');
  // read_only: true once, in x-app, which every service merges; no service turns it off.
  assert.match(/^x-app: &app\n([^]*?)(?=^\S)/m.exec(appCompose)?.[1] ?? '', /^\s*read_only:\s*true\s*$/m, 'the shared app settings are read-only');
  assert.equal([...appCompose.matchAll(/read_only:/g)].length, 1, 'no service overrides read_only');
  for (const [name, body] of app) assert.match(body, /<<: \*(app|api)\b/, `${name} merges the read-only shared settings`);
  assert.deepEqual([...appCompose.matchAll(/^\s*tmpfs:\s*\n((?:\s*- .*\n)+)/gm)].map((m) => m[1].trim()), ['- /tmp'], 'the only writable place is /tmp, gone with the container');
  // The proxy keeps only its certificates in named volumes (a lost one means a new certificate, not lost data); its
  // other mounts are read-only files of the setup.
  const topVolumes = /^volumes:\n((?: {2}.*\n)*)/m.exec(`${proxyCompose}\n`)?.[1] ?? '';
  assert.deepEqual([...topVolumes.matchAll(/^ {2}([A-Za-z0-9_.-]+):/gm)].map((m) => m[1]), ['caddy_data', 'caddy_config'], 'the proxy names only the certificate volumes');
  const mounts = [...proxyCompose.matchAll(/^\s+- ([^\s"]*:\/[^\s"]*)\s*$/gm)].map((m) => m[1]).filter((m) => !/^\d+:\d+$/.test(m));
  assert.ok(mounts.length >= 5, 'the proxy mounts are read');
  for (const m of mounts) assert.match(m, /^\.\/[^:]+:\/[^:]+:ro$|^caddy_(data|config):\/(data|config)$/, `${m}: a read-only setup file or a certificate volume`);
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
  for (const root of ROOTS) {
    const rel = path.relative(REPO_ROOT, root);
    assert.ok(!tfFiles(root).some((f) => /staging/i.test(f.name)), `no staging file in ${rel}`);
    const env = path.join(root, 'env');
    if (fs.existsSync(env)) assert.ok(!fs.readdirSync(env).some((n) => /staging/i.test(n)), `no staging values in ${rel}/env`);
    for (const b of allBlocks(root).filter((x) => x.kind !== 'variable')) assert.doesNotMatch(`${b.labels.join(' ')} ${b.body}`, /\bstaging\b/i, `${rel}: ${b.kind} ${b.labels.join('.')}: no staging`);
  }
  for (const f of fs.readdirSync(path.join(REPO_ROOT, '.github/workflows'))) {
    assert.doesNotMatch(read(`.github/workflows/${f}`), /^\s*environment:\s*['"]?staging/m, `${f}: no staging environment`);
  }
});

test('CA scenario 6 (CICD-07@cloud FR 5): no external «живий» check — no monitor in any OpenTofu root, no scheduled workflow polling the public address', () => {
  const monitor = /oci_health_?checks?_|oci_apm_synthetics|uptimerobot|statuscake|pingdom|betteruptime|cloudflare_(healthcheck|load_balancer_monitor)/i;
  for (const root of ROOTS) {
    for (const b of allBlocks(root)) assert.doesNotMatch(`${b.kind} ${b.labels.join(' ')}`, monitor, `${path.relative(REPO_ROOT, root)}: ${b.kind} ${b.labels.join('.')}`);
  }
  assert.doesNotMatch(read('infra/server/Caddyfile') + appCompose, /uptimerobot|statuscake|pingdom|betteruptime/i);
  // Q-046 «а»: the dropped variant was a scheduled GitHub Actions job requesting the site; no workflow names the public host.
  for (const f of fs.readdirSync(path.join(REPO_ROOT, '.github/workflows'))) {
    assert.doesNotMatch(read(`.github/workflows/${f}`), new RegExp(HOST_RE), `${f}: no request to the public address`);
  }
});
