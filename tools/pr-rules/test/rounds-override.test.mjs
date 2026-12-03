// Створено: 2026-12-03 · Оновлено: 2026-12-03
// The way out of the rounds limit (Рішення ведучого, 2026-12-03): after a third «Changes requested» round the limit
// is passed only with the label rounds-override added by the lead and the latest verdicts Ready on the head.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ROUNDS_OVERRIDE_LABEL, evaluate, roundsLine } from '../lib/merge-ready.mjs';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const D = 'd'.repeat(40);
const OWNER = { login: 'owner' };
const review = (id, commit, body) => ({ id, commit_id: commit, body, submitted_at: `2026-12-0${id}T10:00:00Z`, state: 'COMMENTED', user: OWNER });
const three = (kind = 'Verdict') => [B, C, D].map((c, i) => review(i + 1, c, `${kind}: Changes requested`));

function fakeGh({ reviews, labels = [ROUNDS_OVERRIDE_LABEL], events = [{ event: 'labeled', label: { name: ROUNDS_OVERRIDE_LABEL }, actor: OWNER }], prFiles = ['apps/web/a.ts'] }) {
  const pr = { head: { sha: A }, base: { repo: { owner: OWNER } }, labels: labels.map((name) => ({ name })), body: '', mergeable_state: 'clean', additions: 10, deletions: 2 };
  return async (args) => {
    const p = args[0];
    if (/\/pulls\/\d+$/.test(p)) return JSON.stringify(pr);
    if (p.includes('/reviews')) return JSON.stringify([reviews]);
    if (p.includes('/check-runs')) return JSON.stringify([{ check_runs: [{ name: 'web', status: 'completed', conclusion: 'success' }] }]);
    if (p.includes('/compare/')) return JSON.stringify({ files: [] });
    if (p.includes('/pulls/') && p.includes('/files')) return JSON.stringify([prFiles.map((filename) => ({ filename }))]);
    if (p.includes('/events')) return JSON.stringify([events]);
    if (p.includes('/comments')) return JSON.stringify([[]]);
    throw new Error(`unexpected ${p}`);
  };
}
const run = (over) => evaluate(7, { gh: fakeGh(over), sleep: async () => {} });

test('rounds-override passes the limit: label by the lead and the latest Verdict Ready on the head', async () => {
  const reviews = [...three(), review(4, A, 'Verdict: Ready')];
  const r = roundsLine(reviews, { labels: [ROUNDS_OVERRIDE_LABEL], overrideByLead: true, head: A });
  assert.equal(r.ok, true);
  assert.match(r.text, /passed by the label rounds-override with the latest verdicts Ready on aaaaaaa/);
  const e = await run({ reviews });
  assert.equal(e.ready, true);
  assert.ok(e.lines.some((l) => /^ok   rounds: .*rounds-override/.test(l)));
  // sensitive: both verdicts Ready on the head
  const sec = [...three('Security verdict'), review(4, A, 'Verdict: Ready'), review(5, A, 'Security verdict: Ready')];
  const s = await run({ reviews: sec, labels: [ROUNDS_OVERRIDE_LABEL, 'sensitive:pipeline'] });
  assert.equal(s.ready, true);
});

test('rounds-override does not pass without Ready on the head, without the lead or without the label', async () => {
  // no label: still blocked, the line names the way out
  const plain = roundsLine([...three(), review(4, A, 'Verdict: Ready')], { head: A });
  assert.equal(plain.ok, false);
  assert.match(plain.text, /AGENTS\.md step 5 allows two .*rounds-override/);
  // label, but the latest Ready is on an older head
  const old = await run({ reviews: [...three(), review(4, D, 'Verdict: Ready')] });
  assert.equal(old.ready, false);
  assert.ok(old.lines.some((l) => /^FAIL rounds: .*latest «Verdict» is not Ready on the head aaaaaaa/.test(l)));
  // label and Ready on the head, but the label came from another account
  const other = await run({ reviews: [...three(), review(4, A, 'Verdict: Ready')], events: [{ event: 'labeled', label: { name: ROUNDS_OVERRIDE_LABEL }, actor: { login: 'someone' } }] });
  assert.ok(other.lines.some((l) => /^FAIL rounds: .*not added by the lead/.test(l)));
  // no labeled event at all: fail closed
  assert.equal((await run({ reviews: [...three(), review(4, A, 'Verdict: Ready')], events: [] })).ready, false);
  // sensitive: Verdict Ready on the head, Security verdict not
  const sec = [...three('Security verdict'), review(4, A, 'Verdict: Ready'), review(5, D, 'Security verdict: Ready')];
  const s = roundsLine(sec, { labels: [ROUNDS_OVERRIDE_LABEL], overrideByLead: true, head: A, sensitive: true });
  assert.equal(s.ok, false);
  assert.match(s.text, /latest «Security verdict» is not Ready on the head/);
});
