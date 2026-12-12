// Створено: 2026-12-12 · Оновлено: 2026-12-12
// PRC-02, automation 5: the `merge-gate` CI mode with canned `gh api` answers (ready, stale verdict on an old head,
// sensitive PR without a security verdict, draft, stale event head, API error). Nothing calls GitHub.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluateGate, main } from '../lib/merge-gate.mjs';

const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const review = (id, commit, body) => ({ id, commit_id: commit, body, submitted_at: `2026-12-1${id}T10:00:00Z`, state: 'COMMENTED', user: { login: 'owner' } });

function world(over = {}) {
  const w = { pr: {}, reviews: [review(1, HEAD, 'Verdict: Ready')], files: ['apps/web/a.ts'], fail: false, ...over };
  const pr = { head: { sha: HEAD }, labels: [], body: '', draft: false, created_at: '2026-12-11T00:00:00Z', base: { repo: { owner: { login: 'owner' } } }, additions: 1, deletions: 0, ...w.pr };
  const calls = [];
  const gh = async (args) => {
    const path = args[0];
    calls.push(path);
    if (w.fail) throw new Error('HTTP 500');
    if (/\/pulls\/\d+$/.test(path)) return JSON.stringify(pr);
    if (path.includes('/reviews')) return JSON.stringify([w.reviews]);
    if (path.includes('/pulls/') && path.includes('/files')) return JSON.stringify([w.files.map((filename) => ({ filename, additions: 1, deletions: 0 }))]);
    throw new Error(`unexpected ${path}`);
  };
  gh.calls = calls;
  return gh;
}
const gate = (over, opts) => evaluateGate(7, { gh: world(over), ...opts });
const has = (r, re) => r.lines.some((l) => re.test(l.text));

test('ready: Verdict Ready on the head', async () => {
  const r = await gate();
  assert.equal(r.state, 'ready');
  assert.equal(r.head, HEAD);
});

test('stale verdict: Ready on an old head is red', async () => {
  const r = await gate({ reviews: [review(1, OLD, 'Verdict: Ready')] });
  assert.equal(r.state, 'notready');
  assert.ok(has(r, /latest Ready is on bbbbbbb, head is aaaaaaa/));
});

test('a later Changes requested after Ready is red', async () => {
  const r = await gate({ reviews: [review(1, HEAD, 'Verdict: Ready'), review(2, HEAD, 'Verdict: Changes requested')] });
  assert.equal(r.state, 'notready');
});

test('a review from another account is no verdict', async () => {
  const r = await gate({ reviews: [{ ...review(1, HEAD, 'Verdict: Ready'), user: { login: 'someone' } }] });
  assert.equal(r.state, 'notready');
});

test('sensitive by label: missing Security verdict is red, present is green', async () => {
  const pr = { labels: [{ name: 'sensitive' }, { name: 'sensitive:pipeline' }] };
  const red = await gate({ pr });
  assert.equal(red.state, 'notready');
  assert.ok(has(red, /Security verdict: none/));
  const ok = await gate({ pr, reviews: [review(1, HEAD, 'Verdict: Ready'), review(2, HEAD, 'Security verdict: Ready')] });
  assert.equal(ok.state, 'ready');
});

test('sensitive by path without the label still needs the Security verdict', async () => {
  const r = await gate({ files: ['.github/workflows/x.yml'] });
  assert.equal(r.state, 'notready');
  assert.ok(has(r, /Security verdict: none/));
});

test('Security verdict Ready only on an old head is red', async () => {
  const r = await gate({ pr: { labels: [{ name: 'sensitive' }] }, reviews: [review(1, HEAD, 'Verdict: Ready'), review(2, OLD, 'Security verdict: Ready')] });
  assert.equal(r.state, 'notready');
  assert.ok(has(r, /Security verdict: latest Ready is on bbbbbbb/));
});

test('owner-decision label needs the decision line in the body', async () => {
  const pr = { labels: [{ name: 'owner-decision' }] };
  assert.equal((await gate({ pr })).state, 'notready');
  assert.equal((await gate({ pr: { ...pr, body: 'Рішення власника (2026-12-12): схвалено — «так».' } })).state, 'ready');
});

test('draft: pending, not red, and nothing else is read', async () => {
  const gh = world({ pr: { draft: true }, reviews: [] });
  const r = await evaluateGate(7, { gh });
  assert.equal(r.state, 'draft');
  assert.ok(!gh.calls.some((c) => c.includes('check-runs') || c.includes('/compare/')));
  const out = [];
  const code = await main(['7'], { gh, out: (s) => out.push(s), err: () => assert.fail('no error for a draft') });
  assert.equal(code, 0);
  assert.ok(out.some((l) => l.startsWith('::notice::merge-gate: draft')));
});

test('an event head that differs from the PR head is red (stale run)', async () => {
  const r = await gate({}, { eventHead: OLD });
  assert.equal(r.state, 'notready');
  assert.ok(has(r, /stale run/));
});

test('CI of other checks is not read', async () => {
  const gh = world();
  await evaluateGate(7, { gh });
  assert.ok(!gh.calls.some((c) => c.includes('check-runs') || c.includes('/compare/')));
});

test('main: exit codes and fail closed on an API error', async () => {
  const quiet = { out: () => {}, err: () => {} };
  assert.equal(await main(['7', '--head', HEAD], { gh: world(), ...quiet }), 0);
  assert.equal(await main(['7'], { gh: world({ reviews: [] }), ...quiet }), 1);
  assert.equal(await main(['7'], { gh: world({ fail: true }), ...quiet }), 1);
  assert.equal(await main([], { gh: world(), ...quiet }), 2);
  assert.equal(await main(['7', '--head', 'x'], { gh: world(), ...quiet }), 2);
});
