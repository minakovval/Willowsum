// B2 (docs/plans/release-ui-base.md): the data side of the batch review sheet. Synthetic registers only.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { batchSheet, pickBatch, publicState, snapshotUrl, STATE_KEYS } from '../state-lib.mjs';

const REPO = 'owner/repo', RAW = `https://raw.githubusercontent.com/${REPO}/`;
const reg = (items) => ({ batch: '2026-12-11', counts: { items: items.length, openItems: items.length, rules: 4, rulesNotUpdated: 1 }, items });
const it1 = { id: '2026-12-11-01', kind: 'компоновка екрана', board: 'design/canvas-proposals/2026-12-11/Files.dc.html', title: 'Е-1 Files', status: 'не почато', link: null, open: true };

describe('B2: the batch sheet data of state.json', () => {
  it('B2 DoD: each register item carries the snapshots before and after from the batch state file', () => {
    const s = batchSheet(reg([it1]), { 'Files.dc.html': { before: `${RAW}approved/f.png`, after: `${RAW}main/f.png` } }, REPO);
    assert.equal(s.items[0].before, `${RAW}approved/f.png`);
    assert.equal(s.items[0].after, `${RAW}main/f.png`);
    assert.equal(s.items[0].id, '2026-12-11-01');
    assert.deepEqual(s.counts, { items: 1, open: 1, rules: 4, rulesNotUpdated: 1 });
  });
  it('B2 EC: an item without a board (extra) has no snapshots and stays in the sheet', () => {
    const s = batchSheet(reg([{ ...it1, id: '2026-12-11-90', board: null, link: '#1' }]), { 'Files.dc.html': { before: `${RAW}a.png` } }, REPO);
    assert.equal(s.items.length, 1);
    assert.deepEqual([s.items[0].board, s.items[0].before, s.items[0].after], [null, null, null]);
  });
  it('B2 EC: an empty register gives an empty sheet; no register gives null', () => {
    assert.deepEqual(batchSheet(reg([]), {}, REPO).items, []);
    assert.equal(batchSheet(null), null);
  });
  it('B2 (untrusted input): only https addresses inside the repository raw host are published as snapshots', () => {
    for (const bad of ['http://raw.githubusercontent.com/owner/repo/a.png', 'https://evil.example/owner/repo/a.png', `${RAW}../other/a.png`, `${RAW}a.png?x=1`,
      `${RAW}a.png#f`, 'https://raw.githubusercontent.com/other/repo/a.png', `${RAW}a"onerror=1.png`, `${RAW}a b.png`, 'javascript:alert(1)', `https://u:p${'@'}raw.githubusercontent.com/owner/repo/a.png`, 42, null]) {
      assert.equal(snapshotUrl(bad, REPO), null, String(bad));
    }
    assert.equal(snapshotUrl(`${RAW}main/a.png`, REPO), `${RAW}main/a.png`);
  });
  it('B2: the newest batch with items is chosen, a named batch wins, none gives null', () => {
    const load = (n) => (n === '2026-12-11' ? reg([]) : { ...reg([it1]), batch: n });
    assert.equal(pickBatch(['2026-12-07', '2026-12-11', 'README.md'], load).batch, '2026-12-07');
    assert.equal(pickBatch(['2026-12-07', '2026-12-11'], load, '2026-12-07').batch, '2026-12-07');
    assert.equal(pickBatch(['2026-12-11'], load), null);
    assert.equal(pickBatch([], load), null);
  });
  it('B2: state.json publishes the batch key, and state.mjs writes it', () => {
    assert.ok(STATE_KEYS.includes('batch'));
    assert.equal(publicState({ batch: { batch: 'x' } }).batch.batch, 'x');
    assert.match(readFileSync(new URL('../state.mjs', import.meta.url), 'utf8'), /loadRegister/u);
  });
});
