// Security review of #772 (PRC-02): history.mjs accepts only ISO-UTC times from the published history.json (the page tests went with the old page, D7).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isPoint } from '../history.mjs';

test('PRC-02 (sec #772): history.mjs takes only an ISO UTC time from the published history', () => {
  assert.equal(isPoint(['deadbeef', '2026-11-28T00:00:00Z', null, 1, 1, 2]), true);
  assert.equal(isPoint(['deadbeef', '<b>x</b> 2026', null, 1, 1, 2]), false);
  assert.equal(isPoint(['deadbeef', 'Nov 28 2026', null, 1, 1, 2]), false);
});
