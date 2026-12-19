// Security review of PR #2055 (release cloud C5c part 2, ADR-0016): behaviour tests for the delivery guards that the
// static checks of server-delivery.test.mjs let a weakened guard pass — the tag-to-digest binding in the registry, the
// repository allowlist, and the setup.sh limits on the Run Command user. Synthetic values only; nothing reaches a cloud.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';

const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const stripShell = (t) => t.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const deploy = read('infra/server/deploy');
const TAG = 'abcdef0';
const DIGEST = `sha256:${'0a'.repeat(32)}`;
const OTHER = `sha256:${'0b'.repeat(32)}`;

/** Runs the script's own check_tag() with a fake curl that answers the manifest HEAD request as given. */
function checkTag({ header, curlStatus = 0 }) {
  const fn = deploy.match(/^check_tag\(\) \{\n[^]*?\n\}\n/m)?.[0];
  assert.ok(fn, 'check_tag() is in the delivery script');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec2055-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'curl'), `#!/bin/sh\ncat >/dev/null\nprintf 'HTTP/2 200\\r\\n${header}\\r\\n\\r\\n'\nexit ${curlStatus}\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'registry.token'), ['not', 'a', 'real', 'value'].join('-'));
  const script = [
    'set -euo pipefail',
    `die() { printf 'ERROR: %s\\n' "$*" >&2; exit 1; }`,
    `work='${dir}'; host='xx.ocir.io'; path='ns/willowsum/api'; tag='${TAG}'; digest='${DIGEST}'`,
    fn,
    'check_tag',
    'echo CHECKED',
  ].join('\n');
  const r = spawnSync('bash', ['-c', script], { env: { PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8' });
  fs.rmSync(dir, { recursive: true });
  return r;
}

test('sec #2055 / ADR-0016: the delivery goes on only when the registry tag points at the very digest the pipeline passed', () => {
  const same = checkTag({ header: `Docker-Content-Digest: ${DIGEST}` });
  assert.equal(same.status, 0, same.stderr);
  assert.match(same.stdout, /CHECKED/);
  for (const [what, args, reason] of [
    ['another digest', { header: `Docker-Content-Digest: ${OTHER}` }, /points at another digest/],
    ['no digest header', { header: 'Content-Type: application/json' }, /points at another digest/],
    ['the tag is missing', { header: '', curlStatus: 22 }, /is not in the registry/],
  ]) {
    const r = checkTag(args);
    assert.equal(r.status, 1, what);
    assert.match(r.stderr, reason, what);
    assert.doesNotMatch(r.stdout, /CHECKED/, what);
  }
});

test('sec #2055 / CICD-12: the registry token goes only to an OCI registry host and the one API repository', () => {
  const re = deploy.match(/^REPO_RE='([^']+)'$/m)?.[1];
  assert.ok(re, 'REPO_RE is in the delivery script');
  const matches = (v) => spawnSync('bash', ['-c', '[[ "$1" =~ $2 ]]', '_', v, re]).status === 0;
  assert.ok(matches('xx.ocir.io/ns/willowsum/api'));
  for (const v of ['xx.ocir.io/ns/willowsum/web', 'xx.ocir.io/ns/willowsum/api2', 'xx.ocir.io.example.test/ns/api', 'example.test/ns/api', 'xx.ocir.io/ns/api;id', 'xx.ocir.io/../api', 'xx.ocir.io/api x'])
    assert.equal(matches(v), false, v);
});

test('sec #2055 / ADR-0016 point 4: setup.sh removes the Run Command user from the docker group and keeps the script folder root-owned', () => {
  const body = stripShell(read('infra/server/setup.sh'));
  assert.match(body, /^\s*if id -nG ocarun \| tr ' ' '\\n' \| grep -qx docker; then [^\n]*gpasswd -d ocarun docker/m);
  assert.match(body, /^install -d -m 0700 \/opt\/willowsum\/app$/m);
  assert.match(body, /^chown root:root \/opt\/willowsum$/m);
  assert.match(body, /^chmod 0755 \/opt\/willowsum$/m);
});
