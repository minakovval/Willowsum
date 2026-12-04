// Створено: 2026-12-03
// Security review of PR #1012: the release-key patterns are whole-string matches. A pattern that lost an anchor or
// took any separator would let a stray file be read as a slice or a junk tag select releases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SLICE_FILE_KEYS_RE, REF_RE } from '../lib/config.mjs';
import { parseTag } from '../lib/source.mjs';

test('config SLICE_FILE_KEYS_RE: only a whole `<ID>.<key>.md` name is a slice (no prefix, no suffix)', () => {
  for (const n of ['xBUD-16.accounts.md', 'notes-BUD-16.accounts.md', 'BUD-16.accounts.md.orig', 'BUD-16.accounts.mdx', 'BUD-16.accounts.md.bak']) {
    assert.equal(SLICE_FILE_KEYS_RE.exec(n), null, n);
  }
  assert.equal(SLICE_FILE_KEYS_RE.exec('BUD-16.accounts.md')?.[1], 'BUD-16');
});

test('config REF_RE.slice: a key must be the whole release part', () => {
  for (const r of ['BUD-16@accountsx', 'BUD-16@accounts ', 'BUD-16@poc-v3', 'xBUD-16@accounts']) assert.equal(REF_RE.slice.exec(r), null, r);
});

test('source parseTag: a key term is the whole term; a range takes only … or –', () => {
  for (const t of ['xbudget', 'budgetx', 'лише xbudget', 'budget…cloudx', 'budget/cloud', 'budget cloud', 'budget-cloud']) {
    assert.equal(parseTag(t), null, t);
  }
});
