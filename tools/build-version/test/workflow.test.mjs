// Створено: 2026-12-03
// The CI step that computes the build's version (owner, 2026-12-03): the full history in the jobs that build, the version
// computed by tools/build-version before the web build and the API image, passed only through the environment.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const wf = fs.readFileSync(new URL('../../../.github/workflows/pr-checks.yml', import.meta.url), 'utf8');
const job = (key) => new RegExp(`^ {2}${key}:\\n((?: {4,}.*\\n|\\s*\\n)*)`, 'm').exec(wf)?.[1] ?? '';
const STEP = 'run: node tools/build-version/index.mjs --github-env';

test('web job: full history and tags, the version step before `pnpm build`', () => {
  const web = job('web');
  assert.match(web, /actions\/checkout@[0-9a-f]{40} # v[\d.]+\n {8}with:\n {10}fetch-depth: 0(?: #.*)?\n {10}persist-credentials: false\n/);
  const step = web.indexOf(STEP);
  assert.ok(step > 0, 'the version step is in the web job');
  assert.ok(step < web.indexOf('- run: pnpm build'), 'before the build');
});

test('api checks part: full history only there, the image built with the computed version and commit', () => {
  const api = job('api-parts');
  assert.match(api, /fetch-depth: \$\{\{ matrix\.part == 'checks' && '0' \|\| '1' \}\}/);
  assert.match(api, new RegExp(`if: matrix\\.part == 'checks'\\n {8}${STEP.replace(/[.]/g, '\\.')}`));
  assert.ok(api.indexOf(STEP) < api.indexOf('docker build'), 'before the image build');
  assert.match(api, /docker build -q --build-arg WS_VERSION="\$WS_VERSION" --build-arg WS_COMMIT="\$WS_COMMIT" -f apps\/api\/Dockerfile/);
  assert.match(api, /test "\$\(docker run --rm --entrypoint printenv willowsum-api:ci WS_VERSION\)" = "\$WS_VERSION"/);
});

test('the version reaches scripts only through the environment, never through ${{ }} in a script', () => {
  for (const name of ['web', 'api-parts']) {
    for (const m of job(name).matchAll(/run: \|\n((?: {10,}.*\n)*)/g)) {
      if (/WS_VERSION|WS_COMMIT/.test(m[1])) assert.doesNotMatch(m[1], /\$\{\{/);
    }
  }
});

test('the tool knows no poc-* tags and runs git without a shell', () => {
  for (const file of ['../index.mjs', '../lib.mjs']) {
    const source = fs.readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /poc-/, file);
    assert.doesNotMatch(source, /shell: true|execSync\(|exec\(/, file);
  }
});
