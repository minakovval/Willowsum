// Release cloud C5d (CICD-05@cloud FR 2, FR 3, FR 5; CICD-07@cloud FR 9): the release sequence of the delivery script —
// restore point, migrations, the new image in the free slot next to the live one, the proxy switched after «готовий»,
// the old slot stopped last, and every failure leaving or bringing back the previous release without a schema
// rollback. The script's own release part runs against a fake `docker` that logs each call; synthetic values only,
// nothing reaches a cloud, a registry, Docker or a database.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';
import { NEW, OLD, REPO, at, deploy, release } from '../lib/release-harness.mjs';

const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const stripShell = (t) => t.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const deployCode = stripShell(deploy);
const appCompose = read('infra/server/compose.app.yaml');
const proxyCompose = read('infra/server/compose.yaml');
const caddyfile = stripShell(read('infra/server/Caddyfile'));
const setup = stripShell(read('infra/server/setup.sh'));

test('CICD-05@cloud FR 2, FR 3: restore point, then migrations, then the new slot next to the old one, the switch after «готовий», the old slot stopped last', () => {
  const r = release();
  assert.equal(r.status, 0, r.stderr + r.log);
  const steps = [/run --rm --no-deps -T release scripts\/restore-point\.ts willowsum-abcdef0-\d{8}T\d{6}Z$/, /run --rm --no-deps -T release scripts\/migrate\.ts$/, /up -d --no-deps api-b$/,
    /Health\.Status\}\} cid-api-b$/, /^route: api-b$/, /up -d --no-deps worker scheduler$/, /run --rm --no-deps -T smoke scripts\/smoke\.ts http:\/\/api-b:8080 abcdef0$/, /stop api-a$/, /^RECORD ok restore=willowsum-abcdef0-/];
  const order = steps.map((re) => at(r.lines, re));
  assert.ok(order.every((i) => i >= 0), `every step ran: ${JSON.stringify(order)}\n${r.log}`);
  assert.deepEqual([...order].sort((a, b) => a - b), order, `in this order:\n${r.log}`);
  assert.equal(at(r.lines, /stop api-b|up[^\n]*api-a$/), -1, 'the live slot a is never restarted, and the new slot is not stopped');
  assert.equal(r.live, 'b');
  assert.equal(r.current, `abcdef0 ${NEW}\n`);
  assert.match(r.route, /^reverse_proxy api-b:8080 \{$/m);
  assert.equal(r.previousFile, `abc1234 ${OLD}\n`, 'the release left is the manual rollback target (C5e)');
  assert.match(r.env, new RegExp(`^WS_API_IMAGE_A=${REPO}@${OLD}\nWS_API_IMAGE_B=${REPO}@${NEW}\nWS_API_IMAGE=${REPO}@${NEW}\nWS_RELEASE_IMAGE=${REPO}@${NEW}\n$`));
  // The next release takes the other slot.
  const next = release({ previous: `abcdef0 ${NEW}`, slot: 'b' });
  assert.equal(next.status, 0, next.log);
  assert.ok(at(next.lines, /up -d --no-deps api-a$/) >= 0 && at(next.lines, /stop api-b$/) > at(next.lines, /^route: api-a$/));
});

test('CICD-05@cloud FR 2: the migrations run in the new image while the old release still serves — the release image is the new digest, the worker keeps the old one', () => {
  const r = release({ env: { FAIL_MIGRATE: '1' } });
  assert.equal(r.status, 1);
  assert.match(r.env, new RegExp(`^WS_API_IMAGE=${REPO}@${OLD}$`, 'm'));
  assert.match(r.env, new RegExp(`^WS_RELEASE_IMAGE=${REPO}@${NEW}$`, 'm'));
  assert.match(r.lines.at(-1), /^RECORD failed: migrations; abc1234 still serves restore=willowsum-abcdef0-/);
  assert.equal(at(r.lines, /up -d|reload|stop api/), -1, 'no code is started or switched after failed migrations');
  assert.equal(r.live, 'a');
  assert.match(r.route, /api-a/);
});

test('CICD-05@cloud FR 2: no restore point (archive off or failing) — the release is refused before the migrations and nothing changes', () => {
  const r = release({ env: { FAIL_RP: '1' } });
  assert.equal(r.status, 1);
  assert.match(r.lines.at(-1), /^RECORD refused: no restore point .* restore=-$/);
  assert.equal(at(r.lines, /migrate\.ts|up -d|reload|stop /), -1);
  assert.equal(r.current, '');
});

test('CICD-05@cloud FR 3: a new version that is not «готовий» never gets traffic — the proxy stays on the live slot, the new slot is stopped', () => {
  for (const health of ['unhealthy', 'starting']) {
    const r = release({ env: { HEALTH_b: health } });
    assert.equal(r.status, 1, health);
    assert.equal(at(r.lines, /reload|stop api-a|worker scheduler/), -1, `${health}: no switch\n${r.log}`);
    assert.ok(at(r.lines, /stop api-b$/) >= 0, health);
    assert.match(r.lines.at(-1), /^RECORD failed: not ready; abc1234 still serves/);
    assert.match(r.route, /api-a/);
    assert.equal(r.live, 'a');
  }
});

test('CICD-05@cloud FR 3: a proxy reload that fails leaves the route file and the live slot as they were', () => {
  const r = release({ env: { FAIL_RELOAD: '1' } });
  assert.equal(r.status, 1);
  assert.match(r.route, /^reverse_proxy api-a:8080 \{$/m);
  assert.equal(at(r.lines, /stop api-a|worker scheduler/), -1);
  assert.match(r.lines.at(-1), /^RECORD failed: proxy switch; abc1234 still serves/);
});

test('CICD-05@cloud FR 5: a failure after the switch goes back to the previous image — route, worker and scheduler — with no schema rollback', () => {
  const r = release({ env: { FAIL_ROLES_ONCE: '1' } });
  assert.equal(r.status, 1, r.log);
  const back = at(r.lines, /^route: api-a$/);
  assert.ok(back > at(r.lines, /^route: api-b$/), `the proxy goes back to slot a\n${r.log}`);
  assert.ok(at(r.lines, /stop api-b$/) > back);
  assert.equal(at(r.lines, /stop api-a$/), -1);
  assert.match(r.env, new RegExp(`^WS_API_IMAGE=${REPO}@${OLD}$`, 'm'));
  assert.match(r.lines.at(-1), /^RECORD failed, back to abc1234 restore=willowsum-/);
  assert.equal(at(r.lines, /smoke\.ts/), -1, 'no smoke test of a release that did not come up');
  assert.equal(r.lines.filter((l) => /migrate\.ts/.test(l)).length, 1, 'the migrations run once and are never undone');
  assert.doesNotMatch(deployCode, /down-migrat|migrate[^\n]*(down|rollback|undo)|pg_restore|DROP /i, 'the delivery never rolls the schema back');
  assert.equal(r.live, 'a');
});

test('CICD-05@cloud FR 3: the first release (no previous) starts slot a and switches to it; nothing to stop', () => {
  const r = release({ previous: '', slot: '' });
  assert.equal(r.status, 0, r.log);
  assert.ok(at(r.lines, /^route: api-a$/) > at(r.lines, /Health\.Status\}\} cid-api-a$/));
  assert.equal(at(r.lines, /stop api-/), -1);
  assert.equal(r.live, 'a');
});

test('CICD-05@cloud FR 3: two API slots on the application network, the proxy on that network routes only the API paths to the slot the delivery names, with a graceful reload', () => {
  assert.match(appCompose, /^ {2}api-a:\n {4}<<: \*api\n {4}image: \$\{WS_API_IMAGE_A:\?/m);
  assert.match(appCompose, /^ {2}api-b:\n {4}<<: \*api\n {4}image: \$\{WS_API_IMAGE_B:\?/m);
  assert.match(appCompose, /^x-api: &api\n {2}<<: \*app\n {2}command: \["--role", "api"\]\n[^]*stop_grace_period: 30s/m);
  assert.match(appCompose, /^ {2}release:\n[^]*profiles: \["release"\][^]*path: \.\/migrate\.env\n\s+required: true[^]*entrypoint: \["node"\]/m);
  assert.match(appCompose, /name: willowsum-app\n\s+external: true/);
  assert.match(proxyCompose, /- \.\/upstream:\/etc\/caddy\/upstream:ro/);
  assert.match(proxyCompose, /networks:\n(?:\s+#[^\n]*\n)*\s+default:\n\s+gw_priority: 1\n\s+app: \{\}\n/);
  assert.match(proxyCompose, /name: willowsum-app\n\s+external: true/);
  assert.match(caddyfile, /@app path \/v1\/\* \/health\/live\n\s*handle @app \{\n\s*import \/etc\/caddy\/upstream\/active\.caddy\n\s*\}/);
  assert.match(deployCode, /docker exec willowsum-caddy caddy reload --config \/etc\/caddy\/Caddyfile/);
  assert.match(setup, /docker network inspect willowsum-app >\/dev\/null 2>&1 \|\| docker network create willowsum-app/);
  assert.match(setup, /if \[ ! -f "\$target\/upstream\/active\.caddy" \]; then/, 'a re-run of setup.sh keeps the live route');
  assert.match(setup, /-v "\$target\/upstream:\/etc\/caddy\/upstream:ro" "\$image" \\\n\s+caddy validate/);
});

test('CICD-07@cloud FR 9: a release adds no readiness load on the database — the delivery reads Docker\'s probe, the proxy runs no probe of its own', () => {
  assert.doesNotMatch(deployCode, /health\/ready|wget|curl[^\n]*:8080/, 'the delivery sends no readiness request');
  assert.match(deployCode, /\{\{\.State\.Health\.Status\}\}/);
  assert.doesNotMatch(caddyfile + deployCode, /health_uri|health_interval|health_path/, 'no active health check in the proxy');
  assert.equal([...appCompose.matchAll(/^\s+healthcheck:/gm)].length, 1, 'one probe definition, for the API slots only');
  assert.match(appCompose, /interval: 10s/);
});

test('CICD-05@cloud FR 2: the image carries the release steps, and the delivery refuses to start without the migration role\'s connection or the proxy route', () => {
  const dockerfile = read('apps/api/Dockerfile');
  assert.match(dockerfile, /^COPY apps\/api\/scripts\/restore-point\.ts apps\/api\/scripts\/migrate\.ts apps\/api\/scripts\/smoke\.ts apps\/api\/scripts\/$/m);
  assert.match(dockerfile, /^COPY apps\/api\/schema-exemptions\.json apps\/api\/$/m);
  const open = deployCode.indexOf('journal_open=1');
  for (const check of ['[ -f "$app/migrate.env" ] || die', '[ -f "$proxy/upstream/active.caddy" ] || die'])
    assert.ok(deployCode.indexOf(check) > open, `${check} after the journal opens`);
  assert.match(deployCode, /printf '%s action=%s tag=%s digest=%s previous=%s restore=%s smoke=%s seconds=%s result=%s'/);
});

test('CICD-05@cloud FR 3: behind the proxy the API slots trust exactly one forwarding hop (Caddy), so the per-address limits see the client and not the proxy', () => {
  const services = appCompose.slice(appCompose.indexOf('\nservices:'));
  const api = appCompose.slice(appCompose.indexOf('\nx-api: &api'), appCompose.indexOf('\nservices:'));
  assert.match(api, /^ {2}environment:\n {4}WS_TRUSTED_PROXY_HOPS: "1"$/m, 'the API slots set one trusted hop over api.env');
  assert.equal([...appCompose.matchAll(/WS_TRUSTED_PROXY_HOPS/g)].length, 1, 'set once, for the API slots only');
  assert.doesNotMatch(services, /^\s+ports:/m, 'the slots publish no port, so only the proxy reaches them');
  assert.match(read('infra/server/Caddyfile'), /import \/etc\/caddy\/upstream\/active\.caddy/);
});
