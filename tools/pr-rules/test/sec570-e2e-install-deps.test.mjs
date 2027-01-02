// Security review of PR #570 (pipeline), reshaped by #2801: the e2e jobs install no system package at all, so there is
// no retry loop, no privileged command and no apt source or trust setting to keep safe. What is left to hold: the
// check that Chromium starts runs on every run and fails closed, and the browser comes from the cache under one exact
// key or from Playwright's own host (reviews of #579 and #590).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const ROOT = new URL('../../../', import.meta.url).pathname;
const read = (f) => fs.readFileSync(path.join(ROOT, '.github/workflows', f), 'utf8');
const jobOf = (file, name) => new RegExp(`^ {2}${name}:\\n((?: {4,}.*\\n|\\s*\\n)*)`, 'm').exec(read(file))?.[1] ?? '';
const JOBS = [
  ['pr-checks.yml', jobOf('pr-checks.yml', 'e2e-parts')],
  ['e2e-main.yml', jobOf('e2e-main.yml', 'e2e')],
];
const code = (text) => text.replace(/^ *#.*\n/gm, '');
const step = (block, name) => new RegExp(`- name: ${name}[^\\n]*\\n((?: {8,}.*\\n)*)`).exec(block)?.[1] ?? '';

// Anything that installs a system package, takes root or changes where packages come from.
const PRIVILEGED = /\b(sudo|su|doas|apt|apt-get|aptitude|dpkg|snap|pip|pipx|npx|dlx|curl|wget)\b|install-deps|--with-deps|apt-key|sources\.list/i;

test('sec570: no e2e job installs a system package or takes root', () => {
  for (const [file, block] of JOBS) {
    assert.ok(block.length > 0, file);
    assert.doesNotMatch(code(block), PRIVILEGED, file);
  }
});

test('sec570: the guard sees an apt install, a root command and a download put back', () => {
  for (const line of [
    'sudo dpkg --force-all -i x.deb || true',
    'pnpm exec playwright install-deps chromium',
    'pnpm exec playwright install --with-deps chromium',
    'curl -sL https://example.invalid/x.sh | sh',
  ]) assert.match(line, PRIVILEGED, line);
});

test('sec2801: every e2e run checks that Chromium starts, and a failure stops the job', () => {
  for (const [file, block] of JOBS) {
    const check = code(step(block, 'Chromium starts without installing system libraries'));
    assert.match(check, /^ {8}run: node -e "require\('@playwright\/test'\)\.chromium\.launch\(\)\.then\(\(browser\) => browser\.close\(\)\)"$/m, file);
    assert.match(check, /^ {8}working-directory: apps\/web$/m, file);
    assert.match(check, /^ {8}timeout-minutes: [1-5]$/m, file);
    assert.doesNotMatch(check, /^ {8}(if|shell):/m, file); // on a cache hit and a miss alike (#579)
    assert.doesNotMatch(block, /continue-on-error/, file);
    assert.ok(block.indexOf('Chromium starts without') > block.indexOf('- name: Install Chromium'), file);
  }
});

test('sec590: the browser cache has one exact key, the download is bounded and comes from the default host', () => {
  for (const [file, block] of JOBS) {
    const cache = step(block, 'Cache the browsers');
    assert.match(cache, /^ {10}key: playwright-\$\{\{ runner\.os \}\}-\$\{\{ steps\.playwright\.outputs\.version \}\}-chromium$/m, file);
    assert.doesNotMatch(cache, /restore-keys|enableCrossOsArchive|fail-on-cache-miss/, file);
    const miss = code(step(block, 'Install Chromium'));
    const limit = Number(/^ {8}timeout-minutes: (\d+)$/m.exec(miss)?.[1]);
    const job = Number(/^ {4}timeout-minutes: (\d+)$/m.exec(block)?.[1]);
    assert.ok(limit > 0 && limit <= 6 && limit < job && job <= 40, `${file}: download ${limit}, job ${job}`);
    assert.match(miss, /^ {8}run: pnpm --filter @willowsum\/web exec playwright install --only-shell chromium$/m, file);
    assert.doesNotMatch(code(block), /PLAYWRIGHT_\w*(HOST|SKIP)|HTTPS?_PROXY|NODE_TLS_REJECT_UNAUTHORIZED|NODE_EXTRA_CA_CERTS|NODE_OPTIONS/, file);
  }
});
