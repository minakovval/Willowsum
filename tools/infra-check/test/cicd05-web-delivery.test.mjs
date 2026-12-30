// Release cloud C5 (CICD-05@cloud FR 1, FR 3–FR 5; NFR-14@cloud FR 4): the web app travels inside the API image; the
// delivery copies it out without running the image, treats it as untrusted, and switches it together with the API slot in
// one write of the proxy route, so a way back returns both. The script's own release part runs against a fake `docker`
// and `curl` (lib/release-harness.mjs); setup.sh's route step runs in a temporary folder. Synthetic values only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';
import { NEW, OLD, at, hexOf, release, siteOf } from '../lib/release-harness.mjs';

const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const HOST_RE = JSON.parse(read('brand/brand.json')).appHost.replaceAll('.', '\\.');
const OLDER = `sha256:${'0c'.repeat(32)}`;
const hexes = (...d) => d.map(hexOf).sort();
/** Nothing moved: no restore point, no migration, no start, no switch; the proxy and the folders are as before. */
function untouched(r, why) {
  assert.equal(r.status, 1, why);
  assert.equal(at(r.lines, /restore-point|migrate\.ts|up -d|reload|stop /), -1, `${why}\n${r.log}`);
  assert.deepEqual(r.web, [hexOf(OLD), hexOf(OLD)], why);
  assert.equal(r.live, 'a', why);
  assert.deepEqual(r.sites, hexes(OLD), `${why}: nothing is left behind`);
  assert.equal(r.current, '', why);
}

test('CICD-05@cloud FR 3: the web app is copied out of a stopped container and switched with the API slot in one reload; the one before stays, older ones go', () => {
  const r = release({ served: [OLD, OLDER], unpacked: { [OLD]: 'abc1234', [OLDER]: '1111111' } });
  assert.equal(r.status, 0, r.stderr + r.log);
  const order = [/^create --pull=never --network none \S+@sha256:0b0b/, /^cp cid-site:\/app\/site\/\. -$/, /^rm cid-site$/, /restore-point\.ts/, /^route: api-b$/, new RegExp(`^curl https://${HOST_RE}/version\\.json$`), /^RECORD ok/].map((re) => at(r.lines, re));
  assert.ok(order.every((i) => i >= 0), r.log);
  assert.deepEqual([...order].sort((a, b) => a - b), order, r.log);
  assert.equal(at(r.lines, /^(start|run|exec) .*cid-site/), -1, 'the image is never run for its files');
  assert.equal(r.live, 'b');
  assert.deepEqual(r.web, [hexOf(NEW), hexOf(OLD)], 'served, and the one before it for the assets of open tabs');
  assert.deepEqual(r.sites, hexes(NEW, OLD), 'older folders are removed');
});

test('CICD-05@cloud FR 3: the first release replaces the placeholder', () => {
  const r = release({ slot: '', previous: '' });
  assert.equal(r.status, 0, r.stderr + r.log);
  assert.deepEqual(r.web, [hexOf(NEW), hexOf(NEW)]);
});

test('CICD-05@cloud FR 1: an image without a web app, or with a web app that is not plain files within the limits, is refused before anything changes', () => {
  const cases = [
    ['no /app/site', { image: null }, /holds no web app/],
    ['an empty /app/site', { image: {} }, /holds no web app/],
    ['no index.html', { image: { 'version.json': '{}' } }, /holds no web app/],
    ['a symbolic link', { imageLinks: { 'passwd.txt': '/etc/passwd' } }, /link or a special file/],
    ['index.html is a link', { image: {}, imageLinks: { 'index.html': '/etc/hostname' } }, /link or a special file/],
    ['too large', { env: { SITE_BYTES: String(100 * 1024 * 1024 + 1) } }, /larger than/],
    ['too many files', { image: { ...siteOf('abcdef0'), ...Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`assets/f${i}`, ''])) } }, /more than 5000 entries/],
    ['no container', { env: { FAIL_CREATE: '1' } }, /no container/],
  ];
  for (const [why, options, message] of cases) {
    const r = release(options);
    untouched(r, why);
    assert.match(r.lines.at(-1), /^RECORD refused: release abcdef0 refused: .*; nothing changed/, why);
    assert.match(r.lines.at(-1), message, why);
  }
});

test('CICD-05@cloud FR 4: a site that does not answer with the released version goes back — the previous web app and API slot, in one reload', () => {
  for (const env of [{ FAIL_SITE_CHECK: '1' }, {}]) {
    // The second case: the site answers, but with another commit than the tag of this release.
    const r = release({ env, ...(env.FAIL_SITE_CHECK ? {} : { image: siteOf('1234567') }) });
    assert.equal(r.status, 1, r.log);
    assert.equal(r.live, 'a');
    assert.deepEqual(r.web, [hexOf(OLD), hexOf(NEW)], 'the old web app again; a tab of the failed one still loads its assets');
    assert.match(r.lines.at(-1), /^RECORD failed: smoke, back to abc1234/);
  }
});

test('CICD-05@cloud FR 4: on the first release the failed site check closes the API and shows the placeholder again', () => {
  const r = release({ slot: '', previous: '', env: { FAIL_SITE_CHECK: '1' } });
  assert.equal(r.status, 1);
  assert.match(r.route, /respond "Not deployed" 503/);
  assert.match(r.route, /^\timport placeholder$/m);
});

test('CICD-05@cloud FR 5: the manual rollback returns the web app with the image; an image without one keeps the web app now served', () => {
  const both = { action: 'rollback', tag: 'abc1234', digest: '', previous: `abcdef0 ${NEW}`, files: { previous: `abc1234 ${OLD}\n` }, served: [NEW, OLD], slot: 'b', unpacked: { [NEW]: 'abcdef0', [OLD]: 'abc1234' }, image: null };
  const r = release(both);
  assert.equal(r.status, 0, r.stderr + r.log);
  assert.deepEqual(r.web, [hexOf(OLD), hexOf(NEW)]);
  assert.equal(at(r.lines, /^create /), -1, 'an unpacked folder is used again');
  const bare = release({ ...both, served: [NEW, NEW], unpacked: { [NEW]: 'abcdef0' } });
  assert.equal(bare.status, 0, bare.stderr + bare.log);
  assert.deepEqual(bare.web, [hexOf(NEW), hexOf(NEW)], 'the code goes back, the web app stays');
  assert.match(bare.stderr, /WARNING: the image holds no web app; the web app now served stays/);
  assert.equal(at(bare.lines, /^curl /), -1, 'no version check against a web app of another release');
});

test('CICD-05@cloud FR 3: a re-run of setup.sh rewrites a route of the older form, keeps its live slot, and never touches a current one', () => {
  const setup = read('infra/server/setup.sh');
  const step = setup.slice(setup.indexOf('\ninstall -d -m 0755 "$target/upstream"'), setup.indexOf('\ndocker network inspect willowsum-app'));
  const run = (before) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c5-setup-'));
    fs.mkdirSync(path.join(dir, 'upstream'));
    const file = path.join(dir, 'upstream/active.caddy');
    if (before !== null) fs.writeFileSync(file, before);
    const r = spawnSync('bash', ['-c', `set -euo pipefail; target='${dir}'\n${step}`], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const after = fs.readFileSync(file, 'utf8');
    fs.rmSync(dir, { recursive: true });
    return after.replace(/^#.*\n/, '');
  };
  const closed = 'handle @app {\n\trespond "Not deployed" 503\n}\nhandle {\n\timport placeholder\n}\n';
  assert.equal(run(null), closed);
  assert.equal(run('# c5d\nrespond "Not deployed" 503\n'), closed);
  assert.equal(run('# c5d\nreverse_proxy api-b:8080 {\n\tlb_try_duration 10s\n}\n'), 'handle @app {\n\treverse_proxy api-b:8080 {\n\t\tlb_try_duration 10s\n\t}\n}\nhandle {\n\timport placeholder\n}\n');
  const live = `# x\nhandle @app {\n\trespond "Not deployed" 503\n}\nhandle {\n\timport web ${hexOf(NEW)} ${hexOf(OLD)}\n}\n`;
  assert.equal(run(live), live.replace(/^#.*\n/, ''));
});

test('CICD-05@cloud FR 1: the image build takes the web app of the same run, checks it is of this commit, and puts it into the one API image', () => {
  const workflow = read('.github/workflows/image-build.yml');
  const job = workflow.slice(workflow.indexOf('\n  api-image:'), workflow.indexOf('\n  api-push:'));
  assert.match(job, /needs: \[verify, web\]/);
  assert.match(job, /uses: actions\/download-artifact@[0-9a-f]{40}[^\n]*\n\s+with:\n\s+name: web-\$\{\{ needs\.verify\.outputs\.tag \}\}\n\s+path: \$\{\{ runner\.temp \}\}\/web/);
  assert.match(job, /run: node tools\/release-build\/index\.mjs web-site "\$RUNNER_TEMP\/web"[^]*--build-context site="\$RUNNER_TEMP\/web"/);
  const dockerfile = read('apps/api/Dockerfile');
  assert.match(dockerfile, /^FROM scratch AS site\nCOPY apps\/api\/package\.json \/no-web-app$/m, 'no site without the context: the image still builds');
  assert.match(dockerfile, /^COPY --from=site \/ \/app\/site\/$/m);
  assert.match(read('infra/server/compose.yaml'), /- \.\/site:\/srv\/site:ro/, 'the proxy only reads it');
});
