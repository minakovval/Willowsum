// Security review of #772 (PRC-02): the page parses the #180 body in bounded time, renders events.json fields only
// escaped, and history.mjs accepts only ISO-UTC times from the published history.json.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { isPoint } from '../history.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const PAGE = fs.readFileSync(path.join(ROOT, 'tools/progress-dashboard/index.html'), 'utf8');
const E = (() => {
  const ctx = {};
  vm.runInNewContext(`${/<script id="eff-lib">([\s\S]*?)<\/script>/.exec(PAGE)[1]};this.E = WillowsumEfficiency;`, ctx);
  return ctx.E;
})();

test('PRC-02 (sec #772): a long run of blanks in a #180 note is parsed in linear time', () => {
  const pad = ' '.repeat(2500);
  const t = Date.now();
  E.weighted(10, `моделі: opus ${pad}x`);
  E.parseSessions(`| Сесія | a | b | c | USD | e | f | g | Примітка |\n| ведучий 1 | a | b | c | 1 | e | f | g | Сам ведучий —${pad}x |`);
  assert.ok(Date.now() - t < 500, `took ${Date.now() - t} ms`);
  // the numbers still parse
  assert.equal(E.weighted(10, 'моделі: opus 4 / sonnet 2 млн'), 10 - 2 + 1);
  assert.equal(E.weighted(41.3, 'моделі: opus 34,1 млн / fable 6,1 млн / sonnet 1,1 млн'), 34.1 + 12.2 + 0.55);
  assert.equal(E.parseSessions('| ведучий 1 | a | b | c | 1 | e | f | g | Сам ведучий — 1 062,0 млн |')[0].lead, 1062);
});

test('PRC-02 (sec #772): the events table escapes the PR field of events.json', () => {
  const fn = /function renderEffTable\(\) \{[\s\S]*?\n  \}/.exec(PAGE)[0];
  assert.doesNotMatch(fn, /' \+ e\.pr \+ '/, 'e.pr is concatenated into HTML unescaped');
});

test('PRC-02 (sec #772): history.mjs takes only an ISO UTC time from the published history', () => {
  assert.equal(isPoint(['deadbeef', '2026-11-28T00:00:00Z', null, 1, 1, 2]), true);
  assert.equal(isPoint(['deadbeef', '<b>x</b> 2026', null, 1, 1, 2]), false);
  assert.equal(isPoint(['deadbeef', 'Nov 28 2026', null, 1, 1, 2]), false);
});
