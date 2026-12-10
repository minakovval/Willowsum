// Створено: 2026-12-10 · Оновлено: 2026-12-10
// «Lead state» of #179 (review 57, item 15): at most 10 lead lines, open PRs and agents from GitHub, body ≤ 5 000. No network.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LEAD_STATE_LIMIT, MAX_LEAD_LINES, checkBody, leadStateBody, run } from '../lead-state.mjs';

const pr = (n, extra = {}) => ({ number: n, head: { sha: String(n).padStart(40, 'a') }, labels: [], mergeable_state: 'clean', draft: false, base: { repo: { owner: { login: 'o' } } }, ...extra });
function gh(prs) {
  return async (args) => {
    const p = args[0];
    if (p.startsWith('repos/{owner}/{repo}/pulls?state=open')) return JSON.stringify([prs.map((x) => ({ number: x.number }))]);
    const n = Number(/\/pulls\/(\d+)/.exec(p)?.[1] ?? NaN);
    if (/\/pulls\/\d+$/.test(p)) return JSON.stringify(prs.find((x) => x.number === n));
    if (p.includes('/reviews')) return JSON.stringify([[]]);
    if (p.includes('/check-runs')) return JSON.stringify([{ check_runs: [] }]);
    if (p.includes('/compare/')) return JSON.stringify({ behind_by: 0 });
    throw new Error(`unexpected ${p}`);
  };
}
const collect = async (argv, prs, files = {}) => {
  const out = [];
  const err = [];
  const code = await run(argv, { gh: gh(prs), readFile: (f) => files[f], out: (s) => out.push(s), err: (s) => err.push(s), now: () => '2026-12-10' });
  return { code, out: out.join('\n'), err: err.join('\n') };
};

test('the limits are 10 lead lines and 5 000 characters', () => {
  assert.equal(MAX_LEAD_LINES, 10);
  assert.equal(LEAD_STATE_LIMIT, 5000);
});

test('leadStateBody: header with the date, one line per PR, nothing invented', () => {
  const body = leadStateBody({ date: '2026-12-10', lines: ['#1 → a', '#2 → b'] });
  assert.match(body, /^# Lead state — 2026-12-10\n/);
  assert.ok(body.includes('- #1 → a\n- #2 → b'));
});

test('leadStateBody: at most 10 lead lines; the rest is counted in one line', () => {
  const lines = Array.from({ length: 13 }, (_, i) => `#${i + 1} → x`);
  const body = leadStateBody({ date: 'd', lines });
  assert.equal(body.split('\n').filter((l) => l.startsWith('- #')).length, 10);
  assert.ok(!body.includes('#11 →'));
  assert.match(body, /ще 3 PR/);
});

test('leadStateBody: no open PRs is said, not left empty', () => {
  assert.match(leadStateBody({ date: 'd', lines: [] }), /Відкритих PR немає/);
});

test('checkBody: 5 000 characters pass, 5 001 fail with the length', () => {
  assert.deepEqual(checkBody('я'.repeat(5000)), { ok: true, length: 5000 });
  assert.deepEqual(checkBody('я'.repeat(5001)), { ok: false, length: 5001 });
});

test('run: the open PRs from GitHub in the body, exit 0, stderr empty', async () => {
  const r = await collect([], [pr(5), pr(6, { draft: true })]);
  assert.equal(r.code, 0);
  assert.equal(r.err, '');
  assert.match(r.out, /- #5 → a+5 \| CI none yet/);
  assert.match(r.out, /- #6 → a+6 \(draft\)/);
});

test('run: agents come from the ledger with --ledger', async () => {
  const ledger = '#5\ta\tS\tag1\n';
  const r = await collect(['--ledger', 'l.tsv'], [pr(5)], { 'l.tsv': ledger });
  assert.match(r.out, /agents a:S ag1/);
});

test('run: more than 10 open PRs print 10 lines and the count of the rest', async () => {
  const r = await collect([], Array.from({ length: 12 }, (_, i) => pr(i + 1)));
  assert.equal(r.out.split('\n').filter((l) => l.startsWith('- #')).length, 10);
  assert.match(r.out, /ще 2 PR/);
});

test('run: a body over 5 000 characters is printed, reported on stderr and exits 1', async () => {
  const r = await collect(['--notes', 'n.md'], [pr(1)], { 'n.md': 'я'.repeat(5000) });
  assert.equal(r.code, 1);
  assert.match(r.err, /over the 5000 limit/);
  assert.match(r.out, /# Lead state/);
});

test('run: --notes text is appended after the PR lines', async () => {
  const r = await collect(['--notes', 'n.md'], [pr(1)], { 'n.md': 'Рішення власника: так' });
  assert.ok(r.out.trimEnd().endsWith('Рішення власника: так'));
});

test('run: an unreadable PR is an ERROR line and exit 1, not a silent gap', async () => {
  const broken = async (args) => {
    if (args[0].includes('pulls?state=open')) return JSON.stringify([[{ number: 9 }]]);
    throw new Error('HTTP 500');
  };
  const out = [];
  const code = await run([], { gh: broken, out: (s) => out.push(s), err: () => {}, now: () => 'd' });
  assert.equal(code, 1);
  assert.match(out.join('\n'), /#9 → ERROR HTTP 500/);
});

test('run: unknown arguments give usage and exit 2', async () => {
  const r = await collect(['--bogus'], []);
  assert.equal(r.code, 2);
  assert.match(r.err, /usage/);
});
