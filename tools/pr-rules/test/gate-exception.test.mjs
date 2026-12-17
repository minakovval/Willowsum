// Створено: 2026-12-17
// One-time owner gate exception (owner 2026-12-17, #1857): the label `gate-exception` lifts only the truncated files list
// of the size line and the third «Changes requested» round, under the same trust rule as `size-exception`. Fake `gh api`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasGateExceptionDecisionLine } from '../lib/decision-lines.mjs';
import { GATE_EXCEPTION_LABEL, evaluate, roundsLine, sizeLine } from '../lib/merge-ready.mjs';
import { evaluateGate } from '../lib/merge-gate.mjs';

const [A, B, C, D] = ['a', 'b', 'c', 'd'].map((c) => c.repeat(40));
const OWNER = { login: 'owner' };
const SZ = 'size-exception';
const GT = GATE_EXCEPTION_LABEL;
const LINE = (...labels) => `Рішення власника (2026-12-17): одноразовий виняток; «зробити виключення для цього разу» ${labels.join(' ')}`;
const review = (id, commit, body) => ({ id, commit_id: commit, body, submitted_at: `2026-12-1${id}T10:00:00Z`, state: 'COMMENTED', user: OWNER });
const labeled = (login, label, app = null, at = '2026-12-11T10:00:00Z') => ({ event: 'labeled', label: { name: label }, actor: { login }, created_at: at, performed_via_github_app: app });
const ownerEvents = [labeled('owner', SZ), labeled('owner', GT)];
const manyFiles = Array.from({ length: 3000 }, (_, i) => ({ filename: `docs/x${i}.md`, additions: 1, deletions: 0 }));
const THREE = [review(1, B, 'Verdict: Changes requested'), review(2, C, 'Verdict: Changes requested'), review(3, D, 'Verdict: Changes requested'), review(4, A, 'Verdict: Ready')];

function fakeGh({ labels = [], reviews = [], events = [], files = [{ filename: 'apps/web/a.ts', additions: 10, deletions: 0 }], body = '' } = {}) {
  const eventCalls = [];
  const gh = async (args) => {
    const p = args[0];
    if (/\/pulls\/\d+$/.test(p)) return JSON.stringify({ head: { sha: A }, base: { repo: { owner: OWNER } }, labels: labels.map((name) => ({ name })), body, mergeable_state: 'clean', created_at: '2026-12-10T00:00:00Z' });
    if (p.includes('/reviews')) return JSON.stringify([[...reviews]]);
    if (p.includes('/check-runs')) return JSON.stringify([{ check_runs: [{ name: 'web', status: 'completed', conclusion: 'success' }] }]);
    if (p.includes('/compare/')) return JSON.stringify({ files: [] });
    if (p.includes('/files')) return JSON.stringify([files]);
    if (p.includes('/comments')) return JSON.stringify([[]]);
    if (p.includes('/issues/') && p.includes('/events')) {
      eventCalls.push(p);
      if (events instanceof Error) throw events;
      return JSON.stringify([events]);
    }
    throw new Error(`unexpected ${p}`);
  };
  return { gh, eventCalls };
}
const run = async (o, n = 1857) => {
  const f = fakeGh(o);
  const r = await evaluate(n, { gh: f.gh, sleep: async () => {} });
  return { ...r, ...f };
};
const find = (r, re) => r.lines.find((l) => re.test(l));

const own = { owner: 'o', actor: 'o', viaApp: false };
const files = [{ filename: 'apps/web/a.ts', additions: 900, deletions: 0 }, { filename: 'docs/b.md', additions: 0, deletions: 0 }];

test('gate-exception line: only a well-formed owner line that names the label counts', () => {
  assert.equal(hasGateExceptionDecisionLine(LINE(GT)), true);
  assert.equal(hasGateExceptionDecisionLine(LINE(SZ)), false);
  assert.equal(hasGateExceptionDecisionLine(`gate-exception: власник погодив`), false);
  assert.equal(hasGateExceptionDecisionLine('```\n' + LINE(GT) + '\n```'), false);
});

test('size: a truncated list passes only when both labels count; the text names both', () => {
  const both = sizeLine(manyFiles, [SZ, GT], own, own);
  assert.equal(both.ok, true);
  assert.match(both.text, /truncated.*size-exception and gate-exception/);
  const viaApp = (label) => ({ ...own, viaApp: true, body: LINE(label) });
  assert.equal(sizeLine(manyFiles, [SZ, GT], viaApp(SZ), viaApp(GT)).ok, true);
});

test('size: truncated list fails closed on every missing piece', () => {
  const viaApp = (body) => ({ ...own, viaApp: true, body });
  assert.equal(sizeLine(manyFiles, [SZ], own, own).ok, false); // gate label missing
  assert.equal(sizeLine(manyFiles, [GT], own, own).ok, false); // size label missing
  assert.equal(sizeLine(manyFiles, [SZ, GT], own, { ...own, actor: 'mallory' }).ok, false); // another login
  assert.equal(sizeLine(manyFiles, [SZ, GT], own, viaApp('x')).ok, false); // via an app, no line
  assert.equal(sizeLine(manyFiles, [SZ, GT], own, viaApp(LINE(SZ))).ok, false); // line without gate-exception
  assert.equal(sizeLine(manyFiles, [SZ, GT], own, viaApp(LINE(GT))).ok, true);
  assert.equal(sizeLine(manyFiles, [SZ, GT], own, { owner: 'o', error: 'HTTP 500' }).ok, false);
  assert.equal(sizeLine(manyFiles, [SZ, GT], own, {}).ok, false); // nothing read
  assert.equal(sizeLine(manyFiles, [SZ, GT], { ...own, actor: 'x' }, own).ok, false); // size label by another login
  assert.equal(sizeLine(undefined, [SZ, GT]).ok, false);
});

test('size: a readable list keeps the normal rules; gate-exception does not lift them', () => {
  assert.equal(sizeLine(files, [GT], own, own).ok, false);
  assert.equal(sizeLine(files, [SZ, GT], own, {}).ok, true); // size-exception alone is enough for a readable list
  assert.equal(sizeLine(files, [SZ], { owner: 'o', actor: 'x' }, own).ok, false);
});

test('rounds: three rounds with the label under the trust rule pass; without it the existing FAIL text stays', () => {
  assert.match(roundsLine(THREE).text, /^rounds: third review round caused by findings: .*\(no exception\)$/);
  const ok = roundsLine(THREE, own);
  assert.equal(ok.ok, true);
  assert.match(ok.text, /3 review head\(s\).*gate-exception/);
  assert.equal(roundsLine(THREE, { ...own, actor: 'mallory' }).ok, false);
  assert.equal(roundsLine(THREE, { ...own, viaApp: true, body: 'x' }).ok, false);
  assert.equal(roundsLine(THREE, { ...own, viaApp: true, body: LINE(SZ) }).ok, false);
  assert.equal(roundsLine(THREE, { ...own, viaApp: true, body: LINE(GT) }).ok, true);
  assert.equal(roundsLine(THREE, { owner: 'o', error: 'HTTP 500' }).ok, false);
});

test('evaluate: truncated list with both owner labels and three rounds with the label are ready; events read only when needed', async () => {
  const r = await run({ labels: [SZ, GT], events: ownerEvents, files: manyFiles, reviews: THREE });
  assert.match(find(r, /size/), /^ok\s+size: .*truncated.*size-exception and gate-exception/);
  assert.match(find(r, /rounds/), /^ok\s+rounds: .*gate-exception/);
  const plain = await run({ labels: [GT], events: ownerEvents });
  assert.equal(plain.eventCalls.length, 0); // a readable list and two rounds: nothing to lift
  assert.match(find(plain, /size/), /^ok/);
});

test('evaluate: fail closed on a missing label, another login, an app without the line and an events API error', async () => {
  const noGate = await run({ labels: [SZ], events: ownerEvents, files: manyFiles });
  assert.match(find(noGate, /size/), /^FAIL size: .*truncated/);
  const other = await run({ labels: [SZ, GT], events: [labeled('owner', SZ), labeled('mallory', GT)], files: manyFiles, reviews: THREE });
  assert.match(find(other, /size/), /^FAIL size: .*mallory.*not the owner/);
  assert.match(find(other, /rounds/), /^FAIL rounds: third review round/);
  const app = await run({ labels: [SZ, GT], events: [labeled('owner', SZ), labeled('owner', GT, { id: 1 })], files: manyFiles, reviews: THREE, body: LINE(SZ) });
  assert.match(find(app, /size/), /^FAIL size: .*no «Рішення власника/);
  assert.match(find(app, /rounds/), /^FAIL rounds: third review round/);
  const appOk = await run({ labels: [SZ, GT], events: [labeled('owner', SZ, { id: 1 }), labeled('owner', GT, { id: 1 })], files: manyFiles, reviews: THREE, body: LINE(SZ, GT) });
  assert.match(find(appOk, /size/), /^ok\s+size: .*truncated/); // other lines (a truncated list is «sensitive») are unchanged
  assert.match(find(appOk, /rounds/), /^ok\s+rounds: .*gate-exception/);
  const bad = await run({ labels: [SZ, GT], events: new Error('HTTP 500'), files: manyFiles, reviews: THREE });
  assert.match(find(bad, /size/), /^FAIL size: .*HTTP 500/);
  assert.match(find(bad, /rounds/), /^FAIL rounds: third review round/);
  const noLabel = await run({ events: ownerEvents, reviews: THREE });
  assert.equal(noLabel.eventCalls.length, 0);
  assert.match(find(noLabel, /rounds/), /^FAIL rounds: third review round/);
});

test('scope: gate-exception counts only on #1857 (one-time owner exception), in merge-ready and merge-gate alike', async () => {
  const o = { labels: [SZ, GT], events: ownerEvents, files: manyFiles, reviews: THREE };
  const other = await run(o, 1900);
  assert.match(find(other, /size/), /^FAIL size: .*applies only to PR #1857/);
  assert.match(find(other, /rounds/), /^FAIL rounds: third review round/);
  assert.equal(other.eventCalls.filter((p) => p.includes('/1900/')).length, 1); // only the size-exception event is read
  const gateOther = await evaluateGate(1900, { gh: fakeGh(o).gh });
  assert.equal(gateOther.state, 'notready');
  assert.ok(gateOther.lines.some((l) => !l.ok && /applies only to PR #1857/.test(l.text)));
  assert.ok(gateOther.lines.some((l) => !l.ok && /^rounds: third review round/.test(l.text)));
  const gate1857 = await evaluateGate(1857, { gh: fakeGh(o).gh });
  assert.ok(gate1857.lines.some((l) => l.ok && /^size: .*truncated.*gate-exception/.test(l.text)));
  assert.ok(gate1857.lines.some((l) => l.ok && /^rounds: .*gate-exception/.test(l.text)));
});
