// Створено: 2026-12-19
// Security review of #1993 (ПРЛ-18): a tag that fails the public check (Д-57) is not published, and a broken
// changed.json leaves the other blocks of the week file built («немає даних» for this block only).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as L from '../levels-lib.mjs';
import * as D from '../levels-d5.mjs';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const raw = readFileSync(join(DIR, 'thresholds.json'), 'utf8');
const wth = L.loadWeekThresholds(raw), pth = D.loadProcessThresholds(raw);
const NOW = Date.parse('2026-12-19T12:00:00Z');
const by = (bs, id) => bs.find((b) => b.id === id);

describe('sec #1993: the changed-items block', () => {
  it('a tag with a private-looking value is replaced by «немає даних», the block stays public', () => {
    const tag = ['someone', 'example.com'].join('@');
    const b = D.changedShareBlock({ changed: { tag, changed: 1, total: 4 }, pth });
    assert.equal(b.value, 25);
    assert.ok(!b.parts.some((p) => p.includes(tag)));
    assert.equal(L.publicProblems({ week: { schema: 1, blocks: [b] } }).length, 0);
    void wth; void NOW;
  });
  it('a broken changed.json does not take down the other blocks of the week file', () => {
    const d = mkdtempSync(join(tmpdir(), 'sec1993-'));
    writeFileSync(join(d, 'state.json'), JSON.stringify({ asOf: new Date(NOW).toISOString() }));
    writeFileSync(join(d, 'j.jsonl'), '');
    writeFileSync(join(d, 'changed.json'), '{broken');
    execFileSync('node', [join(DIR, 'levels.mjs'), '--state', join(d, 'state.json'), '--out-dir', join(d, 'o'), '--now', new Date(NOW).toISOString(), '--journal', join(d, 'j.jsonl')], { cwd: d });
    const w = JSON.parse(readFileSync(join(d, 'o', 'week.json'), 'utf8'));
    assert.notEqual(w.ok, false);
    assert.equal(by(w.blocks, 'prl18-changed').state, L.NO_DATA);
    assert.ok(w.blocks.length > 1);
  });
});
