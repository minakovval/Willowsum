// Створено: 2026-12-10 · Оновлено: 2026-12-10
// Follow-ups of a PR → issues (review 57, item 20). Canned `gh api` answers, no network.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classify, moduleOf, parseFollowUps, plan, run } from '../lib.mjs';

const BODY = `## Summary\nx\n\n## Follow-ups\n\n- tools/token-report: prices.json check\n- apps/api: rate limit on /login (security)\n* docs: typo\n\n## How it was tested\n- [x] a\n`;

test('parseFollowUps: bullets of the «Follow-ups» heading until the next heading', () => {
  assert.deepEqual(parseFollowUps(BODY), ['tools/token-report: prices.json check', 'apps/api: rate limit on /login (security)', 'docs: typo']);
});

test('parseFollowUps: the one-line form «Follow-ups: a; b.»', () => {
  assert.deepEqual(parseFollowUps('x\n\nFollow-ups: separate measure; stored run.\n\nNext'), ['separate measure', 'stored run']);
});

test('parseFollowUps: «none» in any form gives no items; a missing section too', () => {
  for (const none of ['none', 'n/a', '—', 'немає', 'Немає.']) assert.deepEqual(parseFollowUps(`## Follow-ups\n${none}\n`), [], none);
  assert.deepEqual(parseFollowUps('no section'), []);
  assert.deepEqual(parseFollowUps(null), []);
});

test('classify: money, data or security items are separate; the rest are plain', () => {
  assert.equal(classify('tools/x: rate limit on /login (security)'), 'security');
  assert.equal(classify('apps/api: rounding of the currency amount'), 'money');
  assert.equal(classify('apps/api: ліміт на гроші'), 'money');
  assert.equal(classify('apps/api: data loss on import'), 'data');
  assert.equal(classify('apps/api: втрата даних при імпорті'), 'data');
  assert.equal(classify('docs: typo'), null);
  assert.equal(classify('tools/x: metadata cleanup'), null, 'a word inside another word is not «data»');
});

test('moduleOf: the prefix before «:» wins, else the most frequent top module of the changed files', () => {
  assert.equal(moduleOf('tools/token-report: a', []), 'tools/token-report');
  assert.equal(moduleOf('no prefix', ['tools/a/x.mjs', 'tools/a/y.mjs', 'docs/z.md']), 'tools/a');
  assert.equal(moduleOf('apps/web/src/a.ts', ['apps/web/src/a.ts']), 'apps/web');
  assert.equal(moduleOf('no prefix', []), 'інше');
});

test('plan: one «Доробки: <module>» issue per module, risky items each their own issue', () => {
  const items = ['tools/a: one', 'tools/a: two', 'apps/api: rate limit (security)', 'docs: typo'];
  const p = plan({ pr: 7, items, files: [], existing: [] });
  assert.deepEqual(p.map((a) => [a.kind, a.title]), [
    ['create', 'Доробки: tools/a'],
    ['create', 'Доробка (security): apps/api: rate limit (security)'],
    ['create', 'Доробки: docs'],
  ]);
  assert.match(p[0].body, /- tools\/a: one\n- tools\/a: two/);
  assert.match(p[0].body, /PR #7/);
});

test('plan: an existing open issue of the module gets a comment, not a new issue', () => {
  const p = plan({ pr: 7, items: ['tools/a: one'], files: [], existing: [{ number: 40, title: 'Доробки: tools/a', body: '', comments: [] }] });
  assert.deepEqual(p.map((a) => [a.kind, a.issue]), [['comment', 40]]);
});

test('plan: a PR already recorded in the issue (marker) is skipped, so a second run adds nothing', () => {
  const marker = '<!-- followups:PR-7 -->';
  const a = plan({ pr: 7, items: ['tools/a: one'], files: [], existing: [{ number: 40, title: 'Доробки: tools/a', body: `x ${marker}`, comments: [] }] });
  const b = plan({ pr: 7, items: ['tools/a: one'], files: [], existing: [{ number: 40, title: 'Доробки: tools/a', body: '', comments: [`y ${marker}`] }] });
  assert.deepEqual([a, b], [[], []]);
});

test('plan: a risky item whose issue title already exists is skipped', () => {
  const title = 'Доробка (money): apps/api: rounding of the currency amount';
  const p = plan({ pr: 7, items: ['apps/api: rounding of the currency amount'], files: [], existing: [{ number: 5, title, body: '', comments: [] }] });
  assert.deepEqual(p, []);
});

function world({ body = BODY, files = ['tools/a/x.mjs'], issues = [], comments = {} } = {}) {
  const writes = [];
  const gh = async (args) => {
    const p = args[0];
    const method = args.includes('-X') ? args[args.indexOf('-X') + 1] : 'GET';
    if (method !== 'GET') {
      writes.push([method, p, args.filter((a) => a.includes('='))]);
      return JSON.stringify({ number: 99, html_url: 'u' });
    }
    if (/\/pulls\/7$/.test(p)) return JSON.stringify({ body });
    if (p.includes('/pulls/7/files')) return JSON.stringify([files.map((filename) => ({ filename }))]);
    if (p.includes('/issues?')) return JSON.stringify([issues]);
    const c = /issues\/(\d+)\/comments/.exec(p);
    if (c) return JSON.stringify([(comments[c[1]] ?? []).map((b) => ({ body: b }))]);
    throw new Error(`unexpected ${p}`);
  };
  return { gh, writes };
}
const go = async (argv, w) => {
  const out = [];
  const err = [];
  const code = await run(argv, { gh: w.gh, out: (s) => out.push(s), err: (s) => err.push(s) });
  return { code, out: out.join('\n'), err: err.join('\n') };
};

test('run: dry-run is the default and writes nothing', async () => {
  const w = world();
  const r = await go(['7'], w);
  assert.equal(r.code, 0);
  assert.equal(w.writes.length, 0);
  assert.match(r.out, /dry-run/);
  assert.match(r.out, /Доробки: tools\/token-report/);
});

test('run: --apply creates the issues with the follow-up label and comments on existing ones', async () => {
  const w = world({ issues: [{ number: 40, title: 'Доробки: docs', body: '' }] });
  const r = await go(['7', '--apply'], w);
  assert.equal(r.code, 0);
  const kinds = w.writes.map(([m, p]) => `${m} ${p.replace('repos/{owner}/{repo}/', '')}`);
  assert.deepEqual(kinds, ['POST issues', 'POST issues', 'POST issues/40/comments']);
  assert.ok(w.writes[0][2].includes('labels[]=follow-up'));
});

test('run: a failed write is an error with exit 1, not swallowed', async () => {
  const w = world();
  const gh = async (args) => {
    if (args.includes('-X')) throw new Error('HTTP 403');
    return w.gh(args);
  };
  const err = [];
  const code = await run(['7', '--apply'], { gh, out: () => {}, err: (s) => err.push(s) });
  assert.equal(code, 1);
  assert.match(err.join('\n'), /HTTP 403/);
});

test('run: bad arguments give usage and exit 2; a PR without follow-ups says so', async () => {
  assert.equal((await go([], world())).code, 2);
  assert.equal((await go(['x'], world())).code, 2);
  const r = await go(['7'], world({ body: 'nothing' }));
  assert.equal(r.code, 0);
  assert.match(r.out, /no follow-ups/);
});
