// Security review of PR #2527 (CICD-05@cloud, NFR-14@cloud): the guards of the web delivery that no test held. The
// script's own copy_site runs against a fake `docker` that streams a synthetic tree. Synthetic values only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';
import { NEW, OLD, deploy, hexOf, release } from '../lib/release-harness.mjs';

const caddy = fs.readFileSync(path.join(REPO_ROOT, 'infra/server/Caddyfile'), 'utf8').replace(/^\s*#.*\n/gm, '');
const web = /^\(web\) \{\n([^]*?)\n\}$/m.exec(caddy)?.[1] ?? '';

test('CICD-05@cloud FR 3 (security): the route the delivery writes sends only the @app paths to the API, everything else to the web app', () => {
  assert.equal(
    release().route.replace(/^#.*\n/, ''),
    `handle @app {\n\treverse_proxy api-b:8080 {\n\t\tlb_try_duration 10s\n\t}\n}\nhandle {\n\timport web ${hexOf(NEW)} ${hexOf(OLD)}\n}\n`,
  );
  const closed = release({ slot: '', previous: '', env: { FAIL_SITE_CHECK: '1' } });
  assert.equal(closed.route.replace(/^#.*\n/, ''), 'handle @app {\n\trespond "Not deployed" 503\n}\nhandle {\n\timport placeholder\n}\n');
});

test('NFR-14@cloud (security): dotfiles and source maps are refused before any file is looked up, and folders are not listed', () => {
  const m = /^\t\t@hidden path_regexp \(\?i\)(\S+)\n\t\trespond @hidden 404$/m.exec(web);
  assert.ok(m, 'the refusal exists');
  assert.ok(m.index < web.indexOf('@previous {') && m.index < web.indexOf('file_server'), 'and stands before both file lookups');
  const hidden = new RegExp(m[1], 'i');
  for (const p of ['/.env', '/.git/config', '/assets/.x-abcdefgh.js', '/assets/index-abcdefgh.js.map', '/A.MAP']) assert.ok(hidden.test(p), p);
  for (const p of ['/', '/index.html', '/version.json', '/assets/index-abcdefgh.js']) assert.ok(!hidden.test(p), p);
  assert.doesNotMatch(caddy, /\bbrowse\b/);
});

test('CICD-05@cloud FR 3 (security): the unpacked files are readable by the proxy, carry no setuid bit, and the copy out of the image is cut at the cap', () => {
  assert.match(deploy, /docker cp "\$site_cid:\/app\/site\/\." - 2>\/dev\/null \| head -c "\$\(\(site_cap \+ 1\)\)" >"\$tar"/, 'the disk is never filled by an image');
  const start = deploy.indexOf('\ndomain=');
  const body = deploy.slice(start, deploy.indexOf('\n# "<served> <the one before>"', start));
  assert.ok(start > 0 && body.includes('copy_site()'));
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'sec2527-'));
  try {
    for (const d of ['bin', 'img/assets', 'proxy/site', 'work']) fs.mkdirSync(path.join(T, d), { recursive: true });
    fs.writeFileSync(path.join(T, 'img/index.html'), 'x');
    fs.writeFileSync(path.join(T, 'img/assets/tool'), 'x');
    fs.chmodSync(path.join(T, 'img/assets/tool'), 0o6777);
    fs.writeFileSync(path.join(T, 'bin/docker'), '#!/bin/sh\ncase "$1" in create) echo cid ;; cp) tar -cf - -C "$T/img" . ;; esac\n', { mode: 0o755 });
    const r = spawnSync('bash', ['-c', `set -euo pipefail; umask 077; proxy="$T/proxy"; work="$T/work"; site_cid=""\n${body}\ncopy_site "r/api@${NEW}"`], { encoding: 'utf8', env: { ...process.env, T, PATH: `${T}/bin:${process.env.PATH}` } });
    assert.equal(r.status, 0, r.stderr);
    const mode = (p) => (fs.statSync(path.join(T, 'proxy/site', hexOf(NEW), p)).mode & 0o7777).toString(8);
    assert.deepEqual([mode('.'), mode('assets'), mode('index.html'), mode('assets/tool')], ['755', '755', '644', '755']);
  } finally {
    fs.rmSync(T, { recursive: true });
  }
});
