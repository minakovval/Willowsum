// D4 security review of #1933: crafted journal and facts rows. Synthetic data only.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as L from '../levels-lib.mjs';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const wth = L.loadWeekThresholds(readFileSync(join(DIR, 'thresholds.json'), 'utf8'));
const NOW = Date.parse('2026-12-18T12:00:00Z'), at = new Date(NOW - 36e5).toISOString();
const jr = (pr, o = {}) => ({ kind: 'pr', pr, at, dir: 'a', diff: { test: 10, src: 10, doc: 10 }, tokens: [{ role: 'w', input: 1000 }], ...o });
const run = (journal, facts = []) => L.weekQualityBlocks({ now: NOW, journal, facts, th: wth, directions: { a: 'Продукт' } });

describe('D4 security: crafted journal and facts', () => {
  it('a journal row whose pr is not an integer never reaches the published PR lists', () => {
    const bad = ['x@example.test', '<img src=x onerror=alert(1)>', 1.5, null];
    const bs = run([...bad.map((pr) => jr(pr, { tokens: [{ role: 'f', input: 9e9 }] })), jr(7)]);
    for (const b of bs) for (const p of b.prs ?? []) assert.ok(Number.isInteger(p), `${b.id}: ${p}`);
    assert.doesNotThrow(() => L.assertPublic({ week: L.levelFile('week', { now: NOW, blocks: bs }) }));
  });
  it('a non-finite token count (JSON 1e999) is not counted', () => {
    const j = JSON.parse(`{"kind":"pr","pr":3,"at":"${at}","dir":"b","tokens":[{"role":"w","input":1e999},{"role":"w","input":2000}]}`);
    assert.equal(run([j]).find((b) => b.id === 'd21-other').value, 2);
  });
});
