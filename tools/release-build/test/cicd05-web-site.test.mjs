// Release cloud C5 (CICD-05@cloud FR 1): the web app that goes into the API image is the build of this very commit; the
// image-build job fails without it. Synthetic values only; temporary folders.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { webSite } from '../index.mjs';

const SHA = 'a'.repeat(40);
const GOOD = { 'index.html': '<html></html>', 'version.json': JSON.stringify({ version: 'v', commit: SHA }), 'assets/index-0123abcd.js': 'x' };

function build(files, links = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c5-web-'));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  for (const [name, target] of Object.entries(links)) fs.symlinkSync(target, path.join(dir, name));
  return dir;
}

test('CICD-05@cloud FR 1: the downloaded web build of this commit passes', () => {
  assert.doesNotThrow(() => webSite(build(GOOD), SHA));
});

test('CICD-05@cloud FR 1: a missing, partial, foreign or unsafe web build fails the image job', () => {
  const without = (name) => Object.fromEntries(Object.entries(GOOD).filter(([n]) => n !== name));
  for (const [files, message, links] of [
    [without('index.html'), /no index\.html/],
    [without('version.json'), /no readable version\.json/],
    [{ ...GOOD, 'version.json': 'not json' }, /no readable version\.json/],
    [{ ...GOOD, 'version.json': JSON.stringify({ commit: 'b'.repeat(40) }) }, /not of this commit/],
    [{ ...GOOD, 'version.json': JSON.stringify({ commit: 'dev' }) }, /not of this commit/],
    [{ ...GOOD, 'assets/index-0123abcd.js.map': '{}' }, /source map/],
    [GOOD, /link or a special file/, { 'x.txt': '/etc/hostname' }],
  ]) assert.throws(() => webSite(build(files, links), SHA), message);
  assert.throws(() => webSite(path.join(os.tmpdir(), 'c5-web-none'), SHA), /web build is missing/);
});
