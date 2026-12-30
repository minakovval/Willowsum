// C9a (ACC-01, NFR-01; owner decision Q-042 «а», 2026-12-10): Cloudflare Access in front of the app as code, the
// third OpenTofu root infra/edge. Applied by the owner locally, never by CI, and off until the owner turns it on.
// Static rules only: nothing here runs against Cloudflare.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { REPO_ROOT, START_DIR, allBlocks, code, resources, tfvars } from '../lib/hcl.mjs';

const EDGE_DIR = path.join(REPO_ROOT, 'infra/edge');
const read = (rel) => fs.readFileSync(path.join(EDGE_DIR, rel), 'utf8');
const readRepo = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
/** The app address, from the brand source (DS-02). */
const HOST_RE = JSON.parse(readRepo('brand/brand.json')).appHost.replaceAll('.', '\\.');
const edge = (type) => resources(type, EDGE_DIR);
const one = (type, name) => {
  const r = edge(type).find((x) => x.labels[1] === name);
  assert.ok(r, `${type}.${name} exists`);
  return { ...r, body: code(r.body) };
};
const variable = (name) => {
  const v = allBlocks(EDGE_DIR).find((b) => b.kind === 'variable' && b.labels[0] === name);
  assert.ok(v, `variable ${name}`);
  return code(v.body);
};
const validation = (name) => {
  const src = /condition\s*=\s*([^\n]+)/.exec(variable(name))?.[1];
  assert.ok(src, `${name} has a validation`);
  return src;
};

test('ACC-01 C9a: the edge root is off by default: committed access_enabled = false, every resource counted by it', () => {
  assert.match(variable('access_enabled'), /type\s*=\s*bool\s*\n\s*default\s*=\s*false/);
  assert.match(code(read('env/production.tfvars')), /^access_enabled\s*=\s*false\s*$/m, 'production.tfvars keeps it off');
  const locals = code(allBlocks(EDGE_DIR).find((b) => b.kind === 'locals').body);
  assert.match(locals, /\bon\s*=\s*var\.access_enabled \? 1 : 0/);
  // The token ID is sensitive (security review of #2067); only «is it set» leaves it, so count still works.
  assert.match(locals, /\bsmoke\s*=\s*var\.access_enabled && nonsensitive\(var\.smoke_service_token_id != ""\) \? 1 : 0/);
  const all = allBlocks(EDGE_DIR).filter((b) => b.kind === 'resource' || b.kind === 'data' || b.kind === 'module');
  assert.ok(all.length >= 5);
  for (const r of all) assert.match(code(r.body), /^\s*count\s*=\s*local\.(on|smoke)\s*$/m, `${r.labels.join('.')} is behind the switch`);
  assert.deepEqual(
    [...new Set(all.map((r) => r.labels[0]))].sort(),
    ['cloudflare_zero_trust_access_application', 'cloudflare_zero_trust_access_policy'],
    'only Access applications and policies: no DNS record, zone setting or tunnel',
  );
});

test('ACC-01 C9a: the family policy allows only the listed addresses, which come from a sensitive variable', () => {
  const family = one('cloudflare_zero_trust_access_policy', 'family');
  assert.match(family.body, /decision\s*=\s*"allow"/);
  assert.match(family.body, /include\s*=\s*\[for e in var\.family_emails : \{ email = \{ email = e \} \}\]/);
  assert.doesNotMatch(family.body, /everyone|email_domain|any_valid_service_token|exclude|require|ip\s*=|geo/, 'no wider rule');
  assert.match(family.body, /precondition\s*\{[^}]*var\.cloudflare_account_id != "" && length\(var\.family_emails\) > 0/s, 'turning it on without addresses fails the plan');
  const v = variable('family_emails');
  assert.match(v, /sensitive\s*=\s*true/);
  assert.match(v, /default\s*=\s*\[\]/);
  // The validation regex, as HCL writes it: a single address, no wildcard.
  const re = new RegExp(/regex\("([^"]+)"/.exec(validation('family_emails'))[1].replaceAll('\\\\', '\\'));
  for (const ok of ['member@example.test', 'a.b+c@sub.example.test']) assert.ok(re.test(ok), ok);
  for (const bad of ['*@example.test', 'example.test', '@example.test', 'a@b', 'a b@example.test']) assert.ok(!re.test(bad), bad);
  assert.match(validation('family_emails'), /distinct\(\[for e in var\.family_emails : lower\(e\)\]\)/);
});

test('ACC-01 C9a: the app application covers the whole host with the family policy (and the smoke one), never the bypass', () => {
  const app = one('cloudflare_zero_trust_access_application', 'app');
  assert.match(app.body, /type\s*=\s*"self_hosted"/);
  assert.match(app.body, /destinations\s*=\s*\[\s*\{ type = "public", uri = var\.app_host \},/);
  assert.match(app.body, /cloudflare_zero_trust_access_policy\.family\[0\]\.id/);
  assert.match(app.body, /cloudflare_zero_trust_access_policy\.smoke/);
  assert.doesNotMatch(app.body, /liveness/, 'the bypass is never attached to the whole host');
  assert.match(app.body, /http_only_cookie_attribute\s*=\s*true/);
  assert.match(app.body, /app_launcher_visible\s*=\s*false/);
  const host = new RegExp(/regex\("([^"]+)"/.exec(validation('app_host'))[1].replaceAll('\\\\', '\\'));
  for (const bad of ['https://willowsum.example.test', 'willowsum.example.test/', '*.example.test', 'willowsum.example.test:443', 'localhost']) assert.ok(!host.test(bad), bad);
  assert.equal(tfvars(path.join(EDGE_DIR, 'env/production.tfvars')).app_host, new RegExp(`^${HOST_RE} \\{$`, 'm').exec(readRepo('infra/server/Caddyfile'))[0].split(' ')[0], 'the same host as the reverse proxy');
});

test('ACC-01 C9a: the one exception is the static liveness path /healthz, bypass for everyone, nothing else', () => {
  const bypass = edge('cloudflare_zero_trust_access_policy').filter((p) => /decision\s*=\s*"bypass"/.test(code(p.body)));
  assert.deepEqual(bypass.map((p) => p.labels[1]), ['liveness'], 'exactly one bypass policy');
  assert.match(code(bypass[0].body), /include\s*=\s*\[\{ everyone = \{\} \}\]/);
  const live = one('cloudflare_zero_trust_access_application', 'liveness');
  assert.match(live.body, /destinations\s*=\s*\[\{ type = "public", uri = "\$\{var\.app_host\}\$\{var\.liveness_path\}" \}\]/);
  assert.match(live.body, /policies\s*=\s*\[\{ id = cloudflare_zero_trust_access_policy\.liveness\[0\]\.id, precedence = 1 \}\]/);
  assert.match(variable('liveness_path'), /default\s*=\s*"\/healthz"/);
  assert.equal(validation('liveness_path'), 'var.liveness_path == "/healthz"', 'the path is pinned, not widened by a variable');
  // Behind the path there is only a static answer of the reverse proxy: no app code, no data.
  assert.match(readRepo('infra/server/Caddyfile'), /handle \/healthz \{\s*respond "ok" 200\s*\}/);
});

test('ACC-01 C9a: smoke tests pass only with the one named service token, never «any valid service token»', () => {
  const smoke = one('cloudflare_zero_trust_access_policy', 'smoke');
  assert.match(smoke.body, /count\s*=\s*local\.smoke/);
  assert.match(smoke.body, /decision\s*=\s*"non_identity"/);
  assert.match(smoke.body, /include\s*=\s*\[\{ service_token = \{ token_id = var\.smoke_service_token_id \} \}\]/);
  for (const r of allBlocks(EDGE_DIR)) assert.doesNotMatch(code(r.body), /any_valid_service_token/);
  assert.equal(edge('cloudflare_zero_trust_access_service_token').length, 0, 'the token (and its secret) is made in the console, never kept in state');
});

test('NFR-01 C9a: no secret, account ID, address or token ID in the folder; the provider reads its token from the environment', () => {
  const provider = allBlocks(EDGE_DIR).filter((b) => b.kind === 'provider');
  assert.equal(provider.length, 1);
  assert.equal(code(provider[0].body).trim(), '', 'provider "cloudflare" {}: no api_token, api_key or email in code');
  const values = [...read('env/secrets.tfvars.example').matchAll(/^\s*#?\s*([a-z_]+)\s*=\s*(\[[^\]]*\]|"[^"]*"|\S+)/gm)];
  assert.ok(values.length >= 4);
  for (const [, key, value] of values) assert.match(value, /^\[?"<[^"<>]+>"\]?$/, `${key}: placeholder only`);
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.name === '.terraform' ? [] : e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  for (const f of walk(EDGE_DIR).filter((f) => !f.endsWith('.terraform.lock.hcl'))) {
    const t = fs.readFileSync(f, 'utf8');
    assert.doesNotMatch(t, /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z0-9.-]+/, `${f}: no e-mail address`);
    assert.doesNotMatch(t, /\b[0-9a-f]{32}\b/, `${f}: no account or zone ID`);
    assert.doesNotMatch(t, /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/, `${f}: no token or application ID`);
  }
  for (const file of ['infra/edge/secrets.auto.tfvars', 'infra/edge/terraform.tfvars', 'infra/edge/env/secrets.auto.tfvars', 'infra/edge/env/production.s3.tfbackend']) {
    assert.equal(spawnSync('git', ['check-ignore', '-q', '--no-index', file], { cwd: REPO_ROOT }).status, 0, `${file} is git-ignored`);
  }
  assert.match(variable('cloudflare_account_id'), /default\s*=\s*""/);
  assert.match(variable('state_passphrase'), /sensitive\s*=\s*true/);
  // Security review of #2067, non-blocking 1: the IDs stay out of plan output, chats and reports.
  for (const name of ['cloudflare_account_id', 'smoke_service_token_id']) assert.match(variable(name), /sensitive\s*=\s*true/, `${name} is sensitive`);
  assert.match(read('versions.tf'), /encryption\s*\{[^]*enforced = true[^]*enforced = true/, 'the state (it holds the addresses) is encrypted');
  assert.match(read('env/backend.s3.tfbackend.example'), /key\s*=\s*"edge\/<environment>\.tfstate"/, 'its own key in the owner bucket');
});

test('NFR-01 C9a: CI only checks the root statically and never plans or applies it', () => {
  const wf = readRepo('.github/workflows/pr-checks.yml');
  const infra = /^ {2}infra:\n([^]*?)(?=^ {2}[a-z0-9-]+:\n|(?![^]))/m.exec(wf)?.[1] ?? '';
  assert.match(infra, /for root in [^\n;]*\binfra\/edge\b[^\n;]*; do\s*\n\s*tofu fmt -check/);
  assert.match(infra, /for root in [^\n;]*\binfra\/edge\b[^\n;]*; do\s*\n\s*tofu -chdir="\$root" init -backend=false -input=false -lockfile=readonly\s*\n\s*tofu -chdir="\$root" validate/);
  const infraYml = readRepo('.github/workflows/infra.yml');
  assert.doesNotMatch(code(infraYml), /infra\/edge|CLOUDFLARE/, 'the plan/apply pipeline never names the edge root');
  assert.doesNotMatch(code(fs.readFileSync(path.join(START_DIR, 'ci/tofu-run.sh'), 'utf8')), /infra\/edge|edge/);
  for (const dir of fs.readdirSync(path.join(REPO_ROOT, '.github/workflows'))) {
    assert.doesNotMatch(code(readRepo(`.github/workflows/${dir}`)), /CLOUDFLARE_API_TOKEN|chdir=["']?infra\/edge["']?\s+(plan|apply)/, `${dir}: no Cloudflare credentials, no plan of the edge root`);
  }
  assert.match(read('versions.tf'), /required_version = "= 1\.13\.2"/);
  assert.match(read('versions.tf'), /source\s*=\s*"cloudflare\/cloudflare"\s*\n\s*version\s*=\s*"= 5\.30\.0"/);
  assert.match(read('.terraform.lock.hcl'), /provider "registry\.opentofu\.org\/cloudflare\/cloudflare" \{\s*\n\s*version\s*=\s*"5\.30\.0"/);
});

test('ACC-01 C9a: the README says nothing is applied, names the switch, the owner steps and what is left to C9b', () => {
  const guide = read('README.md');
  for (const re of [/Nothing is applied/, /access_enabled/, /15-cloudflare-access\.md/, /C9b/, /\/healthz/, /tofu plan/]) assert.match(guide, re);
  assert.match(readRepo('infra/README.md'), /\[`edge\/`\]\(edge\/README\.md\)/);
  // Review of #2067, non-blocking 1: NFR-17 is a condition for turning it on, next to OW9.
  assert.match(guide, /OW9[^]*NFR-17[^]*A reviewed PR sets `access_enabled = true` after both/);
  assert.match(read('env/production.tfvars'), /OW9[^]*NFR-17[^]*a reviewed PR turns it on/);
  // The integrations row lives in tools/pr-rules/test/c9a-edge-docs.test.mjs: the infra job reads nothing under docs/.
});

// Security review of #2067. Access matches an application path together with all its subpaths, so the bypass
// application on /healthz also covers /healthz/<anything>, which the reverse proxy (exact `handle /healthz`) passes on to
// the default handler, later the app. A more specific destination on the family application closes it.
test('ACC-01 C9a (security): the bypass covers /healthz alone; every path below it stays behind the family login', () => {
  const app = one('cloudflare_zero_trust_access_application', 'app');
  const uris = [...app.body.matchAll(/uri = ("[^"]*"|var\.[a-z_]+)/g)].map((m) => m[1]);
  assert.deepEqual(uris, ['var.app_host', '"${var.app_host}/healthz/*"'], 'whole host plus a more specific /healthz/* in the family application');
  const live = one('cloudflare_zero_trust_access_application', 'liveness');
  const liveUris = [...live.body.matchAll(/uri = ("[^"]*")/g)].map((m) => m[1]);
  assert.deepEqual(liveUris, ['"${var.app_host}${var.liveness_path}"'], 'the bypass application has the one exact path, no wildcard');
  assert.match(readRepo('infra/edge/README.md'), /\/healthz\/x/, 'the README check after apply proves a subpath still asks for the login');
});

// Security review of #2067. OpenTofu also loads *.tofu and *.tf.json files (a *.tofu file replaces the *.tf file of the
// same name), which lib/hcl.mjs does not read: such a file would change the policies without any rule above noticing.
test('ACC-01 C9a (security): the edge root holds only files the static rules read', () => {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.name === '.terraform' ? [] : e.isDirectory() ? walk(path.join(dir, e.name)) : [path.relative(EDGE_DIR, path.join(dir, e.name))]));
  for (const f of walk(EDGE_DIR)) {
    assert.doesNotMatch(f, /\.tofu$|\.json$|(^|[/_])override\.tf$/, `${f}: a file OpenTofu loads but the static rules do not read`);
    assert.match(f, /^[a-z]+\.tf$|^\.terraform\.lock\.hcl$|^README\.md$|^env\/[a-z0-9.]+\.(tfvars|example)$|^[a-z]+\.auto\.tfvars$|^env\/[a-z]+\.s3\.tfbackend$/, `${f}: unexpected file in infra/edge`);
  }
});

test('ACC-01 C9a (security): the cookie and preflight settings and the session ceiling stay as decided', () => {
  for (const name of ['app', 'liveness']) {
    const a = one('cloudflare_zero_trust_access_application', name).body;
    assert.match(a, /http_only_cookie_attribute\s*=\s*true/, `${name}: HttpOnly`);
    assert.match(a, /same_site_cookie_attribute\s*=\s*"lax"/, `${name}: SameSite=Lax`);
  }
  assert.match(one('cloudflare_zero_trust_access_application', 'app').body, /options_preflight_bypass\s*=\s*false/, 'no unauthenticated OPTIONS to the app');
  assert.match(validation('session_duration'), /<= 168$/, 'an Access login lasts at most a week');
});
