// Release cloud C3 (the C3 row of release-cloud.md): the base of the manual server. The reserved public address is in the
// owner root (infra/start-owner/network.tf); Docker, automatic security updates and the reverse proxy are a versioned,
// idempotent script and compose file (infra/server) that the owner runs in their own SSH session. Static rules only:
// nothing here runs against the cloud or on a server. The owner guide and the DNS task are checked in
// tools/pr-rules/test/c3-server-docs.test.mjs: the infra job is skipped on a docs-only change.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { OWNER_DIR, REPO_ROOT, START_DIR, allBlocks, code, resources, tfFiles } from '../lib/hcl.mjs';

const SERVER_DIR = path.join(REPO_ROOT, 'infra/server');
const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
/** The app address, from the brand source (DS-02). */
const HOST_RE = JSON.parse(read('brand/brand.json')).appHost.replaceAll('.', '\\.');
const caddyfile = read('infra/server/Caddyfile');
const compose = read('infra/server/compose.yaml');
const setup = read('infra/server/setup.sh');
const network = read('infra/start-owner/network.tf');
const stripShell = (t) => t.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const caddyCode = code(caddyfile);

test('NFR-01@cloud FR 1, criterion «Шифрування в передачі»: HSTS for one year with includeSubDomains on every response of the site, not preloaded', () => {
  const header = /^\s*header\s*\{([^}]*)\}/m.exec(caddyCode)?.[1] ?? '';
  const m = /Strict-Transport-Security\s+"max-age=(\d+); includeSubDomains"/.exec(header);
  assert.ok(m, 'Strict-Transport-Security with includeSubDomains');
  assert.ok(Number(m[1]) >= 31536000, 'max-age at least one year');
  assert.doesNotMatch(header, /preload/i, 'no preload: not quickly reversible, the zone is shared');
  // The header block is at site level, outside handle: it covers /healthz, the placeholder and the future app.
  const site = new RegExp(`${HOST_RE}\\s*\\{([^]*)\\n\\}\\s*$`).exec(caddyCode)?.[1] ?? '';
  const outsideHandle = site.replace(/handle[^{]*\{[^}]*\}/g, '');
  assert.match(outsideHandle, /Strict-Transport-Security/);
});

test('NFR-01@cloud FR 1: TLS 1.2 and 1.3 only, certificates automatic and from the public CA, HTTP redirects to HTTPS', () => {
  assert.match(caddyCode, /protocols\s+tls1\.2\s+tls1\.3/);
  assert.doesNotMatch(caddyCode, /tls1\.[01]\b|ssl3/i, 'no TLS 1.0 / 1.1');
  assert.doesNotMatch(caddyCode, /auto_https\s+(off|disable_redirects)|local_certs|tls\s+internal|acme_ca|ca\s+https?:|ciphers|skip_install_trust|on_demand/, 'no switch that turns off redirects or automatic certificates, no staging CA, no cipher list to weaken');
  assert.doesNotMatch(caddyCode, /^\s*http:\/\//m, 'no plain-HTTP site that would serve content');
  assert.match(caddyCode, new RegExp(`^${HOST_RE}\\s*\\{`, 'm'), 'the site is named by its host: Caddy then redirects port 80 and gets the certificate itself');
  assert.doesNotMatch(caddyCode, /https?:\/\/willowsum/, 'a scheme in the site address would switch the redirect off');
});

test('NFR-01@family FR 19, criterion «Гібридний обмін ключами в TLS»: the proxy image is pinned to a version whose TLS offers the hybrid X25519MLKEM768, and no key-exchange list is forced', () => {
  const m = /^\s*image:\s*caddy:(\d+)\.(\d+)\.(\d+)@sha256:[0-9a-f]{64}\s*$/m.exec(compose);
  assert.ok(m, 'caddy:<major>.<minor>.<patch>@sha256:<digest>, never latest or a floating tag');
  assert.ok(Number(m[1]) > 2 || (Number(m[1]) === 2 && Number(m[2]) >= 10), 'Caddy 2.10+ (Go 1.24): X25519MLKEM768 on by default');
  assert.doesNotMatch(caddyCode, /\bcurves\b/, 'no `curves` list: the default keeps the hybrid and the classic exchange, a forced list could drop one');
  assert.doesNotMatch(caddyCode, /mlkem768\s*$|only/i);
});

test('NFR-01@cloud FR 1: the placeholder site and the health page need no application; the route to the app is only the file the delivery writes (C5d)', () => {
  assert.match(caddyCode, /handle\s+\/healthz\s*\{\s*respond\s+"ok"\s+200\s*\}/);
  assert.match(caddyCode, /file_server/);
  assert.ok(fs.existsSync(path.join(SERVER_DIR, 'placeholder/index.html')));
  assert.doesNotMatch(caddyCode, /reverse_proxy/, 'the upstream is upstream/active.caddy, written by /opt/willowsum/deploy (C5d), not here');
  assert.doesNotMatch(read('infra/server/placeholder/index.html'), /<script|https?:\/\//i, 'a static page with no script and no outside link');
});

test('Q-067 / owner decision «в»: only TCP 80 and 443 are published, no HTTP/3 over UDP, the security list is not in code', () => {
  const ports = [...compose.matchAll(/^\s*-\s*"(\d+:\d+(?:\/\w+)?)"\s*$/gm)].map((m) => m[1]);
  assert.deepEqual(ports.sort(), ['443:443', '80:80']);
  assert.match(caddyCode, /protocols\s+h1\s+h2\s*$/m, 'no h3: UDP 443 is not open in the security list');
  for (const dir of [START_DIR, OWNER_DIR]) {
    for (const f of tfFiles(dir)) {
      assert.doesNotMatch(code(f.text), /oci_core_(security_list|default_security_list|network_security_group\w*|vcn|subnet|route_table|internet_gateway)\b/, `${f.name}: the network and its rules stay manual`);
      assert.doesNotMatch(code(f.text), /\b22\b.*(ingress|source)|ssh_authorized_keys/i, `${f.name}: no SSH rule or key in code`);
    }
  }
  // The only firewall code is in two files of their own: infra/server/imds-guard (the instance metadata, ADR-0016 point 4;
  // server-delivery.test.mjs, c14b-review.test.mjs) and infra/server/db-guard (TCP 5432, #2177; server-db-path.test.mjs).
  // setup.sh names the image's rule loader only to order their units after it and to re-apply them when it restarts.
  const setupNoOrdering = stripShell(setup)
    .replace(/^After=netfilter-persistent\.service network-pre\.target$/gm, '')
    .replace(/^PartOf=netfilter-persistent\.service$/gm, '');
  assert.doesNotMatch(setupNoOrdering, /\b(iptables|ip6tables|nft|ufw|firewall-cmd|netfilter-persistent)\b/, 'the script does not touch the firewall');
  assert.doesNotMatch(stripShell(setup), /sshd_config|systemctl (restart|reload) (ssh|sshd)|ssh-keygen|authorized_keys|PermitRootLogin/, 'the script does not change SSH');
  assert.match(setup, /passwordauthentication/, 'it only checks that password login is off');
});

test('CICD-07@cloud FR 1 / release cloud row 10: one RESERVED public IP on the server\'s primary private IP, in the owner root, found by lookup', () => {
  const [ip] = resources('oci_core_public_ip', OWNER_DIR);
  assert.ok(ip, 'oci_core_public_ip in infra/start-owner');
  assert.match(ip.body, /lifetime\s*=\s*"RESERVED"/);
  assert.match(ip.body, /private_ip_id\s*=\s*one\(local\.primary_private_ip_ids\)/);
  assert.match(ip.body, /compartment_id\s*=\s*local\.compartment_id/, 'in the IaC compartment, not the root');
  assert.match(ip.body, /freeform_tags\s*=\s*local\.tags/);
  assert.match(network, /is_primary/, 'only the primary private IP');
  assert.match(network, /a\.state == "ATTACHED"/);
  assert.match(ip.body, /precondition\s*\{[^}]*length\(local\.server_vnic_ids\) == 1[^}]*length\(local\.primary_private_ip_ids\) == 1/s, 'exactly one VNIC and one primary private IP, else stop');
  assert.match(network, /data "oci_core_vnic_attachments" "server"\s*\{[^}]*instance_id\s*=\s*var\.server_ocid/s);
  assert.match(code(read('infra/start-owner/outputs.tf')), /output "server_public_ip"\s*\{[^}]*oci_core_public_ip\.server\.ip_address/s);
  assert.equal(resources('oci_core_public_ip', START_DIR).length, 0, 'CI root: no public IP (CI has no right to it)');
});

test('CICD-07@cloud FR 1 / Q-064 «в»: the reserved address cannot be destroyed by a plan, and the server cannot be replaced', () => {
  const [ip] = resources('oci_core_public_ip', OWNER_DIR);
  assert.match(ip.body, /lifecycle\s*\{[^]*?prevent_destroy\s*=\s*true/);
  for (const dir of [START_DIR, OWNER_DIR]) {
    for (const b of allBlocks(dir)) {
      if (b.kind === 'resource') {
        assert.doesNotMatch(b.labels[0], /^oci_core_(instance|instance_\w+|volume|boot_volume\w*|volume_attachment|vnic_attachment|private_ip|image|console_\w+)$/, `${b.labels.join('.')}: the server is not managed`);
      }
    }
    for (const f of tfFiles(dir)) {
      assert.doesNotMatch(code(f.text), /\buser_data\b|\bmetadata\s*=|^\s*import\s*\{|ssh_authorized_keys/m, `${f.name}: no user_data, metadata or import that could replace the server`);
    }
  }
  // The only things that read the server are the two data sources, and they only read (the third reads the namespace).
  assert.deepEqual(allBlocks(OWNER_DIR).filter((b) => b.kind === 'data').map((b) => b.labels[0]).sort(), ['oci_core_private_ips', 'oci_core_vnic_attachments', 'oci_objectstorage_namespace']);
});

test('CICD-12@cloud FR 1: no OCID, IP address, e-mail or secret in the server files and the owner-root address code', () => {
  const files = [
    ...fs.readdirSync(SERVER_DIR, { recursive: true }).filter((f) => fs.statSync(path.join(SERVER_DIR, f)).isFile()).map((f) => path.join('infra/server', f)),
    'infra/start-owner/network.tf',
    'infra/start-owner/outputs.tf',
    'infra/start-owner/env/secrets.tfvars.example',
  ];
  assert.ok(files.length >= 7);
  for (const f of files) {
    // The link-local metadata address, loopback and the private database bridge of the server (#2177) are fixed, well-known
    // addresses, not identifiers.
    const t = read(f).replaceAll('169.254.169.254', '').replaceAll('127.0.0.1', '').replace(/\b10\.213\.0\.[01]\b/g, '');
    assert.doesNotMatch(t, /ocid1\.[a-z]+\.oc1\.[.a-z0-9]{6,}/, `${f}: OCID`);
    assert.doesNotMatch(t, /\b(?:\d{1,3}\.){3}\d{1,3}\b/, `${f}: IPv4 address`);
    assert.doesNotMatch(t, /[\w.+-]+@[\w-]+\.[\w.-]+/, `${f}: e-mail`);
    assert.doesNotMatch(t, /(password|token|secret|api[_-]?key)\s*[:=]\s*\S{8,}/i, `${f}: secret-shaped value`);
  }
});

test('CICD-07@cloud FR 1: setup.sh is idempotent and safe to run twice: strict mode, checks before every change, config validated before start', () => {
  assert.match(setup, /^#!\/usr\/bin\/env bash\n/);
  assert.match(setup, /^set -euo pipefail$/m);
  assert.equal(spawnSync('bash', ['-n', path.join(SERVER_DIR, 'setup.sh')]).status, 0, 'bash syntax');
  assert.match(setup, /command -v docker[^]*docker compose version/, 'Docker only when missing');
  assert.match(setup, /cmp -s/, 'files are written only when different');
  assert.match(setup, /\[ "\$\(id -u\)" -eq 0 \]/, 'root check');
  assert.match(setup, /VERSION_ID:-}" = "24\.04"/, 'refuses an OS it was not made for');
  assert.match(setup, /docker compose config -q/);
  assert.match(setup, /caddy validate/, 'the Caddyfile is validated before the proxy is started');
  assert.match(setup, /docker compose up -d/, 'a no-op when nothing changed');
  const body = stripShell(setup);
  assert.doesNotMatch(body, /curl[^\n|]*\|\s*(ba)?sh|wget[^\n|]*\|\s*(ba)?sh/, 'no «curl | sh»');
  assert.doesNotMatch(body, /docker (volume|system) (rm|prune)|rm -rf|down -v|--force|:latest/, 'nothing destructive, no floating image');
  assert.doesNotMatch(body, /GITHUB|gh_token|ghp_|OCI_|oci |tofu/i, 'no GitHub token and no cloud access on the server (CICD-12, CICD-07 FR6)');
  assert.match(body, /download\.docker\.com[^]*signed-by=/, 'Docker packages come from the signed repository');
});

test('NFR-01@cloud FR 1 / hardening: the proxy container is not privileged and has no access to the Docker socket or the host network', () => {
  const c = code(compose);
  assert.match(c, /cap_drop:\s*\n\s*- ALL/);
  assert.match(c, /cap_add:\s*\n\s*- NET_BIND_SERVICE\s*\n/);
  assert.match(c, /no-new-privileges:true/);
  assert.match(c, /read_only:\s*true/);
  assert.doesNotMatch(c, /privileged|docker\.sock|network_mode|pid:\s*host|\/etc:|:\/host/);
  assert.match(c, /restart:\s*unless-stopped/, 'comes back after the night reboot of the updates');
  assert.match(c, /driver:\s*journald/, 'logs of the proxy go to journald, bounded by the host (C8a)');
  for (const v of c.matchAll(/^\s*-\s*(\.\/[^:\s]+):[^\s]*$/gm)) {
    assert.match(v[0], /:ro\s*$/, `${v[1]}: configuration is mounted read-only`);
  }
});

test('NFR-01@cloud FR 1 / CICD-07@cloud FR 1: the security-only origins list replaces the stock list (#clear), not appends to it', () => {
  const clear = setup.search(/^#clear "Unattended-Upgrade::Allowed-Origins";$/m);
  const block = setup.search(/^Unattended-Upgrade::Allowed-Origins\s*\{/m);
  assert.ok(clear >= 0, 'the stock list (updates, proposed) is cleared first');
  assert.ok(clear < block, '#clear comes before the list');
});

test('NFR-01@cloud FR 1 / CICD-07@cloud FR 1: automatic updates are security-only, reboot at night, and the package lists refresh daily', () => {
  const origins = /Allowed-Origins\s*\{([^]*?)\n\};/.exec(setup)?.[1] ?? '';
  const list = [...origins.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.ok(list.length >= 1);
  for (const o of list) assert.match(o, /-(apps-|infra-)?security$/, `${o}: security pocket only`);
  assert.doesNotMatch(origins, /-updates|-proposed|-backports|docker/i, 'neither general updates nor Docker\'s repository');
  assert.match(setup, /APT::Periodic::Update-Package-Lists "1"/);
  assert.match(setup, /APT::Periodic::Unattended-Upgrade "1"/);
  assert.match(setup, /Automatic-Reboot "true"/);
  assert.match(setup, /Automatic-Reboot-Time "03:30"/);
  assert.match(setup, /apt-daily-upgrade\.timer/);
});

test('CICD-07@cloud FR 1: the setup scripts wait for the apt lock instead of failing when Ubuntu updates itself', () => {
  for (const file of ['infra/server/setup.sh', 'infra/server/backup/setup-backup.sh']) {
    const text = read(file);
    const at = text.search(/^apt-get\(\) \{ command apt-get -o DPkg::Lock::Timeout=300 "\$@"; \}$/m);
    assert.ok(at >= 0, file);
    const first = text.search(/^[^#\n]*apt-get (-\S+ )*(update|install)/m);
    assert.ok(first === -1 || at < first, `${file}: defined before the first call`);
  }
});
