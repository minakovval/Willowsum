// Release cloud C5c part 2 (ADR-0016): the server side of the delivery — the one fixed script that OCI Run Command
// may call, the application compose project, and the limits setup.sh puts on the Run Command user. Static rules and
// the script's argument checks with a fake `id`; nothing here runs against the cloud, Docker or a server.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';

const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const stripShell = (t) => t.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const deployPath = path.join(REPO_ROOT, 'infra/server/deploy');
const deploy = read('infra/server/deploy');
const deployCode = stripShell(deploy);
const guard = stripShell(read('infra/server/imds-guard'));
const app = read('infra/server/compose.app.yaml');
const appCode = stripShell(app);
const setup = read('infra/server/setup.sh');
const access = read('infra/start-owner/access.tf');
const TAG = 'abcdef0';
const DIGEST = `sha256:${'0a'.repeat(32)}`;

/** Runs the script with a fake `id` (uid as given) first on PATH; nothing else is faked, so it must stop before any action. */
function runDeploy(args, uid = '0') {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-bin-'));
  fs.writeFileSync(path.join(bin, 'id'), `#!/bin/sh\necho ${uid}\n`, { mode: 0o755 });
  for (const tool of ['flock', 'docker', 'curl']) fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\necho "UNEXPECTED ${tool}" >&2\nexit 99\n`, { mode: 0o755 });
  const r = spawnSync('bash', [deployPath, ...args], { env: { PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8' });
  fs.rmSync(bin, { recursive: true });
  return r;
}

test('CICD-05@cloud FR1 / ADR-0016: the delivery script takes exactly a 7-character tag and a sha256 digest, and refuses anything else before any action', () => {
  assert.equal(spawnSync('bash', ['-n', deployPath]).status, 0, 'bash syntax');
  assert.ok(fs.statSync(deployPath).mode & 0o111, 'executable in the repository');
  for (const args of [[], [TAG], [TAG, DIGEST, 'x'], ['ABCDEF0', DIGEST], ['abcdef', DIGEST], [`${TAG};id`, DIGEST], [TAG, 'latest'], [TAG, `${DIGEST} x`], [TAG, `sha256:${'0A'.repeat(32)}`], ['$(id)', DIGEST]]) {
    const r = runDeploy(args);
    assert.equal(r.status, 1, JSON.stringify(args));
    assert.match(r.stderr, /^ERROR: (usage|the tag|the digest)/, JSON.stringify(args));
    assert.doesNotMatch(r.stderr, /UNEXPECTED/, 'no lock, no docker, no network before the arguments are checked');
  }
  const notRoot = runDeploy([TAG, DIGEST], '1000');
  assert.equal(notRoot.status, 1);
  assert.match(notRoot.stderr, /run as root/);
});

test('CICD-12@cloud FR 11, CICD-05@cloud FR1: a `drill-…` tag (the restore drill image in the same repository) is never a release — the script, its sudoers rules and the delivery workflow refuse it', () => {
  const drill = 'drill-1234567-1';
  for (const args of [[drill, DIGEST], ['rollback', drill]]) {
    const r = runDeploy(args);
    assert.equal(r.status, 1, JSON.stringify(args));
    assert.match(r.stderr, /^ERROR: the tag/, JSON.stringify(args));
    assert.doesNotMatch(r.stderr, /UNEXPECTED/);
  }
  const rules = [...setup.matchAll(/^ocarun ALL=\(root\) NOPASSWD: \/opt\/willowsum\/deploy \^(.+)\$$/gm)].map((m) => new RegExp(`^${m[1]}$`));
  assert.equal(rules.length, 2);
  for (const rule of rules) for (const args of [`${drill} ${DIGEST}`, `rollback ${drill}`]) assert.doesNotMatch(args, rule);
  // every tag check of the delivery workflow is the 7-character one
  const checks = [...read('.github/workflows/delivery.yml').matchAll(/"\$TAG" =~ (\S+)/g)].map((m) => m[1]);
  assert.ok(checks.length >= 4);
  assert.deepEqual([...new Set(checks)], ['^[0-9a-f]{7}$']);
});

test('CICD-05@cloud FR1 / ADR-0016: the image runs by digest, the registry tag must point at that digest, and the repository comes from the server\'s own file, never sourced', () => {
  assert.match(deployCode, /check_tag\(\)[^]*docker-content-digest[^]*\[ "\$found" = "\$digest" \]/);
  assert.match(deployCode, /docker pull -q "\$repo@\$digest"/);
  // C5d: every image of the app project (two API slots, worker and scheduler, release steps) is <repository>@<digest>.
  assert.match(deployCode, /^new_img="\$repo@\$digest"$/m);
  assert.match(deployCode, /^ {2}old_img="\$repo@\$\{previous#\* \}"$/m);
  assert.match(deployCode, /printf 'WS_API_IMAGE_A=%s\\nWS_API_IMAGE_B=%s\\nWS_API_IMAGE=%s\\nWS_RELEASE_IMAGE=%s\\n' "\$img_a" "\$img_b" "\$img_roles" "\$new_img"/);
  assert.doesNotMatch(deployCode, /^\s*img_\w+="(?!\$(new_img|old_img)")/m, 'a slot gets only the new or the previous digest');
  assert.doesNotMatch(deployCode, /\$repo:\$tag|:latest/, 'never by a tag');
  assert.match(deployCode, /sed -n 's\/\^WS_API_REPOSITORY=\/\/p' "\$app\/release\.conf"/);
  // #2191: the one exception is the root-owned login file of setup.sh, shared with drill-image-pull; never a data file.
  assert.deepEqual(deployCode.match(/^\s*(source|\.)\s+\S.*$/gm)?.map((l) => l.trim()), ['. "$registry_lib"'], 'no other file is sourced');
  assert.match(deployCode, /^registry_lib=\/opt\/willowsum\/registry-login\.sh(\s|$)/m);
  assert.match(deployCode, /REPO_RE='\^\[a-z0-9-\]\+\\\.ocir\\\.io/, 'the token goes to an OCI registry host only');
  assert.match(deployCode, /flock -n 9/, 'one delivery at a time');
});

test('CICD-12@cloud / CICD-07@cloud FR6: the server pulls with its own instance principal — no stored registry credential, no GitHub token; the login is removed on exit', () => {
  const loginCode = stripShell(read('infra/server/registry-login.sh')); // registry_login, sourced by the delivery (#2191)
  assert.match(loginCode, /http:\/\/169\.254\.169\.254\/opc\/v2\//);
  assert.match(loginCode, /\/v1\/x509/);
  assert.match(loginCode, /"\$\{registry_docker:-docker\}" login --username BEARER_TOKEN --password-stdin "\$host" <"\$work\/registry\.token"/);
  assert.doesNotMatch(loginCode, /GITHUB|ghp_|gh_token|api\.github\.com|OCI_[A-Z_]*SECRET|password=|curl[^\n]*\s(-u|--user)\s|--password\s+[^-\s]|\bset -x\b/i);
  assert.match(deployCode, /export DOCKER_CONFIG="\$work\/docker"/);
  assert.match(deployCode, /trap cleanup EXIT/);
  assert.match(deployCode, /cleanup\(\) \{[^]*docker logout "\$host"/);
  assert.doesNotMatch(deployCode, /GITHUB|ghp_|gh_token|api\.github\.com|OCI_[A-Z_]*SECRET|password=/i);
  assert.doesNotMatch(deployCode, /curl[^\n]*\s(-u|--user)\s|--password\s+[^-\s]|\bset -x\b/, 'no credential on a command line, no trace');
  assert.match(deployCode, /umask 077/);
});

test('CICD-05@cloud FR6 (server journal; CICD-08@cloud п. 4 stays open until the Run Command job): every delivery after the lock writes one journal line — action, tag, digest, previous, restore point, smoke, seconds, result — also when refused or failed', () => {
  assert.match(deployCode, /printf '%s action=%s tag=%s digest=%s previous=%s restore=%s smoke=%s seconds=%s result=%s'/);
  assert.match(deployCode, /record ok/);
  assert.match(deployCode, /die\(\) \{[^]*record "refused: \$\*"/);
  assert.match(deployCode, /cleanup\(\) \{[^]*record "failed \(exit \$rc\)"/);
  assert.match(deployCode, /record "failed, back to/);
});

test('CICD-05@cloud FR 3, FR 5 (C5d; behaviour in cicd05-release-switch.test.mjs): a release that is not «готовий» never gets traffic, and only a well-formed previous release is gone back to', () => {
  assert.match(deployCode, /Health\.Status[^]*healthy\) return 0/);
  assert.match(deployCode, /if \[\[ "\$previous" =~ \^\[0-9a-f\]\{7\}\\ sha256:\[0-9a-f\]\{64\}\$ \]\]; then\n\s+old_img="\$repo@\$\{previous#\* \}"/);
  assert.match(deployCode, /printf '%s %s\\n' "\$tag" "\$digest" >"\$app\/current"/, 'the previous release is remembered only after a success');
});

test('ARC-02 FR 1 / hardening: the application runs one image in three roles, by digest, unprivileged, read-only, with no published port and bounded logs', () => {
  assert.match(appCode, /image: \$\{WS_API_IMAGE:\?/);
  for (const role of ['worker', 'scheduler']) assert.match(appCode, new RegExp(`^ {2}${role}:\\n {4}<<: \\*app\\n {4}command: \\["--role", "${role}"\\]`, 'm'));
  // C5d: the API role in two slots (api-a, api-b), both from the same anchor on top of the app settings.
  assert.match(appCode, /^x-api: &api\n {2}<<: \*app\n {2}command: \["--role", "api"\]/m);
  for (const slot of ['a', 'b']) assert.match(appCode, new RegExp(`^ {2}api-${slot}:\\n {4}<<: \\*api\\n`, 'm'));
  assert.match(appCode, /cap_drop:\n\s+- ALL/);
  assert.doesNotMatch(appCode, /cap_add|privileged|docker\.sock|network_mode|pid:\s*host|ports:|user:\s*root/);
  assert.match(appCode, /read_only: true/);
  assert.match(appCode, /no-new-privileges:true/);
  assert.match(appCode, /driver: journald\n\s+options:\n\s+tag: willowsum-app/); // bounded by the host (C8a)
  assert.match(appCode, /path: \.\/api\.env\n\s+required: true/, 'configuration from the server file, not the repository');
  assert.match(appCode, /\/health\/ready/);
});

test('ADR-0016 point 4: setup.sh lets the Run Command user run only the delivery script with a tag and a digest (or `rollback` and a tag, C5e), keeps it out of the docker group and from the instance metadata', () => {
  const body = stripShell(setup);
  assert.match(body, /^ocarun ALL=\(root\) NOPASSWD: \/opt\/willowsum\/deploy \^\[0-9a-f\]\{7\} sha256:\[0-9a-f\]\{64\}\$$/m);
  assert.match(body, /^ocarun ALL=\(root\) NOPASSWD: \/opt\/willowsum\/deploy \^rollback \[0-9a-f\]\{7\}\$$/m);
  assert.equal([...body.matchAll(/NOPASSWD/g)].length, 3, 'two rules (and the check for broader ones)');
  assert.match(body, /visudo -cqf "\$sudoers"/, 'checked before it is installed');
  assert.match(body, /install -m 0440 "\$sudoers" \/etc\/sudoers\.d\/willowsum-deploy/);
  assert.match(body, /install -o root -g root -m 0755 "\$here\/\$f" "\/opt\/willowsum\/\$f"/, 'root owns the script');
  assert.match(body, /gpasswd -d ocarun docker/);
  assert.match(body, /ExecStart=\/opt\/willowsum\/imds-guard/);
  assert.match(body, /systemctl enable willowsum-imds-guard\.service/);
  assert.doesNotMatch(body, /usermod -aG docker|adduser ocarun docker/);
  assert.doesNotMatch(body, /\/opt\/willowsum\/deploy\s+[0-9a-f]{7}|willowsum-app.*up -d/, 'setup.sh never starts a release itself');
});

test('ADR-0016 point 4: the metadata guard is one outbound rule for the Run Command user to the metadata HTTP port — nothing inbound, no flush, no other user', () => {
  const rules = [...guard.matchAll(/^rule="([^"]+)"$/gm)].map((m) => m[1]);
  assert.deepEqual(rules, ['OUTPUT -d 169.254.169.254/32 -p tcp --dport 80 -m owner --uid-owner $user -j REJECT']);
  assert.match(guard, /^user=ocarun$/m);
  assert.match(guard, /iptables -C \$rule 2>\/dev\/null \|\| iptables -I \$rule/);
  // F6 (C14): the one forwarded rule, for the proxy bridge only, the metadata HTTP port only (DNS on :53 stays).
  assert.deepEqual([...guard.matchAll(/^proxy_rule="([^"]+)"$/gm)].map((m) => m[1]), ['DOCKER-USER -i ws-proxy -d 169.254.169.254/32 -p tcp --dport 80 -j REJECT']);
  const applyProxy = guard.indexOf('iptables -C $proxy_rule 2>/dev/null || iptables -I $proxy_rule');
  assert.ok(applyProxy > 0 && applyProxy < guard.indexOf('id -u "$user"'), 'the proxy rule is applied, before and apart from the Run Command user');
  assert.doesNotMatch(guard, /INPUT|FORWARD|-F\b|-X\b|--flush|-P\s|ip6tables|nft|ufw|netfilter-persistent save/);
});

test('ADR-0016 / C5b: the server may only read the one API repository — no push, no delete', () => {
  const stmt = access.split('\n').find((l) => /server_group\} to read repos/.test(l)) ?? '';
  assert.match(stmt, /target\.repo\.name = '\$\{local\.registry_repository\}'/);
  assert.match(stmt, /REPOSITORY_INSPECT', request\.permission = 'REPOSITORY_READ'\}\}",$/);
  assert.doesNotMatch(access.split('\n').filter((l) => /server_group\}/.test(l)).join('\n'), /manage repos|use repos|REPOSITORY_UPDATE|REPOSITORY_DELETE/);
});

test('CICD-05@cloud FR6 (review 6426553546): a refusal for missing or malformed server configuration comes after the lock with the journal open, so it is a journal line too', () => {
  const open = deployCode.indexOf('journal_open=1');
  assert.ok(open > deployCode.indexOf('flock -n 9'), 'the journal opens after the lock');
  for (const check of ['[ -f "$app/release.conf" ] || die', '[[ "$repo" =~ $REPO_RE ]] || die', '[ -f "$app/api.env" ] || die']) {
    assert.ok(deployCode.indexOf(check) > open, `${check} runs with the journal open`);
  }
  assert.match(deployCode, /^host=""/m, 'cleanup reads $host under set -u before release.conf is read');
  assert.match(deployCode, /cleanup\(\) \{[^]*\[ -z "\$host" \] \|\| docker logout "\$host"/);
});

test('ADR-0016 point 4 (security review 6426539666): the metadata guard comes back after a firewall reload — the unit restarts with the rule loader, and every delivery applies it again before the login', () => {
  assert.match(stripShell(setup), /^\[Unit\][^[]*^PartOf=netfilter-persistent\.service$/m);
  const reapply = deployCode.indexOf('/opt/willowsum/imds-guard >/dev/null || die');
  assert.ok(reapply > deployCode.indexOf('journal_open=1'), 'a failure is a journal line');
  assert.ok(reapply < deployCode.indexOf('\nregistry_login\n'), 'before the server reaches the metadata or the registry');
});
