import test from 'node:test';
import assert from 'node:assert/strict';
import {
  lastReportAt, reminderStatus, classifyBranch, openPrBranches, mergedPrAtHead, isProtectedName, renderList, DAY,
} from '../lib.mjs';

const now = Date.parse('2026-12-12T12:00:00Z');
const iso = (daysAgo) => new Date(now - daysAgo * DAY).toISOString();

test('lastReportAt picks the newest report-looking comment and ignores others', () => {
  const comments = [
    { body: "# Об'єднане рев'ю 56: процес", created_at: '2026-12-03T09:00:00Z' },
    { body: 'відповідь ведучого', created_at: '2026-12-11T09:00:00Z' },
    { body: '**Сесія рев\'ю** старт', created_at: '2026-12-10T09:00:00Z' },
    { body: "  # Об'єднане рев'ю 99", created_at: '2026-12-12T09:00:00Z' },
  ];
  assert.equal(lastReportAt(comments), '2026-12-10T09:00:00Z');
  assert.equal(lastReportAt([]), null);
  assert.equal(lastReportAt(null), null);
});

test('reminderStatus: 8 days passes, older fails, none or garbage fails', () => {
  assert.equal(reminderStatus(iso(7), now).ok, true);
  assert.equal(reminderStatus(iso(8), now).ok, true);
  assert.equal(reminderStatus(iso(8.1), now).ok, false);
  assert.equal(reminderStatus(null, now).ok, false);
  assert.equal(reminderStatus('not a date', now).ok, false);
  assert.match(reminderStatus(iso(10), now).message, /10 days old/);
});

const base = { name: 'claude/x', sha: 'a1', protected: false, hasOpenPr: false, aheadBy: 0, mergedPrSameHead: false, committedAt: iso(10) };

test('classifyBranch: merged-into-main old branch is stale', () => {
  assert.deepEqual(classifyBranch(base, 'main', now), { stale: true, reason: 'all-commits-in-main' });
});
test('classifyBranch: squash-merged PR at same head is stale', () => {
  assert.equal(classifyBranch({ ...base, aheadBy: 4, mergedPrSameHead: true }, 'main', now).stale, true);
});
test('classifyBranch: never main, default, release, protected or open-PR branches', () => {
  for (const name of ['main', 'develop', 'release/1', 'hotfix-2', 'gh-pages']) {
    assert.equal(classifyBranch({ ...base, name }, 'develop', now).stale, false, name);
  }
  assert.equal(classifyBranch({ ...base, protected: true }, 'main', now).stale, false);
  assert.equal(classifyBranch({ ...base, hasOpenPr: true }, 'main', now).stale, false);
});
test('classifyBranch: unmerged commits are kept', () => {
  assert.deepEqual(classifyBranch({ ...base, aheadBy: 2 }, 'main', now), { stale: false, reason: 'unmerged-commits' });
});
test('classifyBranch: fail closed on unknown facts', () => {
  assert.equal(classifyBranch({ ...base, protected: undefined }, 'main', now).stale, false);
  assert.equal(classifyBranch({ ...base, hasOpenPr: undefined }, 'main', now).stale, false);
  assert.equal(classifyBranch({ ...base, aheadBy: null }, 'main', now).stale, false);
  assert.equal(classifyBranch({ ...base, committedAt: null }, 'main', now).stale, false);
  assert.equal(classifyBranch({ ...base, committedAt: 'x' }, 'main', now).stale, false);
});
test('classifyBranch: a fresh branch is not stale', () => {
  assert.equal(classifyBranch({ ...base, committedAt: iso(1) }, 'main', now).reason, 'too-new');
});

test('openPrBranches counts only same-repo heads', () => {
  const prs = [
    { head: { ref: 'a', repo: { full_name: 'o/r' } } },
    { head: { ref: 'b', repo: { full_name: 'fork/r' } } },
    { head: { ref: 'c', repo: null } },
  ];
  assert.deepEqual([...openPrBranches(prs, 'o/r')], ['a']);
  assert.deepEqual([...openPrBranches([{ head: { ref: 'top', repo: { full_name: 'fork/r' } }, base: { ref: 'stack-base' } }], 'o/r')], ['stack-base']);
});

test('mergedPrAtHead needs merged_at, the same sha and the default branch as base', () => {
  assert.equal(mergedPrAtHead([{ merged_at: '2026-12-01T00:00:00Z', head: { sha: 's' }, base: { ref: 'main' } }], 's', 'main'), true);
  assert.equal(mergedPrAtHead([{ merged_at: null, head: { sha: 's' }, base: { ref: 'main' } }], 's', 'main'), false);
  assert.equal(mergedPrAtHead([{ merged_at: 'x', head: { sha: 't' }, base: { ref: 'main' } }], 's', 'main'), false);
  assert.equal(mergedPrAtHead([{ merged_at: 'x', head: { sha: 's' }, base: { ref: 'feature' } }], 's', 'main'), false);
  assert.equal(mergedPrAtHead([{ merged_at: 'x', head: { sha: 's' }, base: { ref: 'main' } }], 's', undefined), false);
});

test('isProtectedName and renderList', () => {
  assert.equal(isProtectedName('', 'main'), true);
  assert.match(renderList([{ name: 'a', reason: 'r' }], { deleted: ['a'] }), /`a` — r \(deleted\)/);
  assert.match(renderList([]), /None\./);
});
