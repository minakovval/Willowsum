// Security review of #1997 (PRC-02, D7): the D7 blocks carry only numbers and fixed text; no string or link of state.json
// reaches the published level files (П8, Д-57), whatever the state holds.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cloudBlock, reviewBlocks } from '../levels-d7.mjs';

const MARK = 'zz-state-text-zz';
const hostile = {
  current: { key: 'accounts', name: MARK },
  releases: [{ n: 4, key: 'accounts', name: MARK }, { n: 8, key: 'cloud', name: MARK }],
  cloud: { status: MARK, href: `javascript:${MARK}`, release: { n: 8, name: MARK } },
  batch: { href: `javascript:${MARK}`, title: MARK, counts: { open: 2 } },
  shots: [{ title: MARK, href: `javascript:${MARK}` }],
};
const strings = (v) => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(strings) : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : []);

describe('D7 (sec #1997): no state string leaves cloudBlock or reviewBlocks', () => {
  it('a state with text in every field gives the fixed titles, parts and links only', () => {
    const out = [cloudBlock(hostile), ...reviewBlocks(hostile), cloudBlock({ ...hostile, cloud: { ...hostile.cloud, status: 'deployed' } })];
    for (const s of strings(out)) assert.ok(!s.includes(MARK), `state text in ${s}`);
    assert.deepEqual(out.map((b) => b.href), ['#week', 'owner.html#batch', 'owner.html#news', '#week']);
  });
});
