// Security review of #1512 (C3): guards that the mutants M14b and M21 showed were untested.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const noComments = (t, mark) => t.split('\n').filter((l) => !l.trim().startsWith(mark)).join('\n');

test('NFR-01@cloud FR 1 / hardening: the Caddy admin API stays on the container loopback (default) or off, never on every interface', () => {
  const caddy = noComments(read('infra/server/Caddyfile'), '#');
  const admin = caddy.match(/^\s*admin\s+(\S+)/m);
  if (admin) assert.match(admin[1], /^(off|localhost:\d+|127\.0\.0\.1:\d+|unix\/\S+)$/, `admin ${admin[1]}: reachable from other containers`);
  assert.doesNotMatch(read('infra/server/compose.yaml'), /\b2019\b/, 'admin port never published');
});

test('CICD-07@cloud FR 1 / supply chain: everything the root script downloads comes over HTTPS', () => {
  const setup = noComments(read('infra/server/setup.sh'), '#');
  assert.doesNotMatch(setup, /http:\/\//, 'no plain-HTTP download in a script run as root');
  assert.match(setup, /curl -fsSL https:\/\/download\.docker\.com\/linux\/ubuntu\/gpg/);
});

test('CICD-07@cloud FR 1 / supply chain: the Docker apt key is checked against its published fingerprint before apt trusts it', () => {
  const setup = noComments(read('infra/server/setup.sh'), '#');
  assert.match(setup, /gpg --show-keys --with-colons/);
  assert.match(setup, /9DC858229FC7DD38854AE2D88D81803C0EBFCD88/);
  assert.match(setup, /\|\| \{ rm -f [^}]*die /, 'a wrong key stops the script before the repository is added');
});
