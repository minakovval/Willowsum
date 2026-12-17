// ===== FILE: tools/progress-dashboard/test/levels-sec.test.mjs =====
// Security review of #1876 (PRC-02 D1, Д-57): guards whose removal the D1 tests did not notice.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as L from '../levels-lib.mjs';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const th = L.loadThresholds(readFileSync(join(DIR, 'thresholds.json'), 'utf8'));
const NOW = Date.parse('2026-12-17T12:00:00Z');

describe('Д-57 (security review #1876): the public-data guard', () => {
  it('the CLI writes nothing when a previous file it would carry over is not public', () => {
    const d = mkdtempSync(join(tmpdir(), 'lv-sec-'));
    mkdirSync(join(d, 'prev'));
    const meta = { ...L.buildLevels({ now: NOW, at: {}, th }).meta, contact: 'x' };
    writeFileSync(join(d, 'prev', 'meta.json'), JSON.stringify(meta));
    writeFileSync(join(d, 'bad.json'), '{');
    assert.throws(() => execFileSync('node', [join(DIR, 'levels.mjs'), '--state', 'bad.json', '--prev-dir', 'prev', '--out-dir', 'out'], { cwd: d, stdio: 'pipe' }));
    assert.equal(existsSync(join(d, 'out', 'meta.json')), false);
  });
  it('a nested object inside a block cannot carry unlisted keys', () => {
    const f = L.buildLevels({ now: NOW, at: {}, th, blocks: { today: [{ id: 'b1', value: { contact: 1 } }] } });
    assert.ok(L.publicProblems(f).length);
  });
  it('a forbidden value used as a key name is caught', () => {
    const f = L.buildLevels({ now: NOW, at: {}, th, blocks: { today: [{ id: 'b1', prs: [{ 'me@example.com': 1 }] }] } });
    assert.ok(L.publicProblems(f).length);
  });
});

describe('levels.html draws data as text only', () => {
  it('no HTML sink in the page script', () => {
    const page = readFileSync(join(DIR, 'levels.html'), 'utf8');
    assert.doesNotMatch(page, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/u);
    assert.match(page, /e\.textContent = text/u);
  });
});
