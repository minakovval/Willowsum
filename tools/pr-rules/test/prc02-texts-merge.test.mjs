// Створено: 2026-12-31 · Оновлено: 2026-12-31
// PRC-02 (owner 2026-12-31): the two text catalogues need no sync when they merge cleanly and the keys hold.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluate } from '../lib/merge-ready.mjs';
import { parseCatalogue, textsMerge, TEXT_CATALOGUES } from '../lib/texts-merge.mjs';

const [UK, EN] = TEXT_CATALOGUES;
const BASE = ['a.one', 'a.two', 'a.three', 'a.four', 'a.five', 'a.six', 'a.seven', 'a.eight'];

const catalogue = (keys, lang = 'uk', raw = []) => [
  '/**', ' * Header.', ' */',
  lang === 'uk' ? 'export const uk = {' : 'export const en: Messages = {',
  ...keys.flatMap((k) => (k.startsWith('long.') ? [`  "${k}":`, `    'text "${k}"',`] : [`  "${k}": "text ${k}",`])),
  ...raw,
  lang === 'uk' ? '} as const satisfies Record<string, string>;' : '};',
  '',
].join('\n');

const insert = (keys, at, ...add) => [...keys.slice(0, at), ...add, ...keys.slice(at)];
const without = (keys, k) => keys.filter((x) => x !== k);
const versions = (base, main, head, lang) => ({ base: catalogue(base, lang), main: catalogue(main, lang), head: catalogue(head, lang) });
const both = (main, head, base = BASE) => ({ [UK]: versions(base, main, head, 'uk'), [EN]: versions(base, main, head, 'en') });
const file = (filename, ...added) => ({ filename, status: 'modified', patch: ['@@ -1 +1 @@', ...added.map((l) => `+${l}`)].join('\n') });
const run = (catalogues, { mainFiles = [], prFiles = [] } = {}) => textsMerge({ catalogues, mainFiles, prFiles });
const refused = (r, re) => {
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.match(r.reason, re);
  assert.ok(!r.reason.includes('no sync needed'));
};

test('different keys on both sides merge cleanly', () => {
  const r = run(both(insert(BASE, 1, 'main.new', 'long.main'), insert(BASE, 6, 'pr.new')));
  assert.deepEqual(r, { ok: true, keys: BASE.length + 3 });
});

test('adjacent or same line: conflict', () => {
  refused(run(both(insert(BASE, 2, 'main.new'), insert(BASE, 2, 'pr.new'))), /conflict/);
});

test('same key added on both sides in different places', () => {
  refused(run(both(insert(BASE, 1, 'x.new'), insert(BASE, 6, 'x.new'))), /duplicated key x\.new/);
});

test('key only in uk', () => {
  const c = both(insert(BASE, 1, 'main.new'), insert(BASE, 6, 'pr.new'));
  c[EN] = versions(BASE, BASE, insert(BASE, 6, 'pr.new'), 'en');
  refused(run(c), /key only in uk.*main\.new/);
});

test('removed key used by the other side, both directions', () => {
  refused(run(both(without(BASE, 'a.two'), insert(BASE, 6, 'pr.new')), { prFiles: [file('apps/web/a.tsx', "t('a.two')")] }), /a\.two.*apps\/web\/a\.tsx/);
  refused(run(both(insert(BASE, 1, 'main.new'), without(BASE, 'a.seven')), { mainFiles: [file('apps/web/b.tsx', "t('a.seven')")] }), /a\.seven.*apps\/web\/b\.tsx/);
});

test('removed key not used; a use on the same side or a removed line does not count', () => {
  const r = run(both(without(BASE, 'a.two'), insert(BASE, 6, 'pr.new')), {
    mainFiles: [file('apps/web/b.tsx', "t('a.two')")],
    prFiles: [{ filename: 'apps/web/a.tsx', status: 'modified', patch: "@@ -1 +1 @@\n-t('a.two')\n+x" }, { filename: 'docs/a.png', status: 'added' }, { filename: 'packages/api-contract/openapi.json', status: 'modified' }],
  });
  assert.equal(r.ok, true, JSON.stringify(r));
});

test('missing patch on the other side refuses only when a key was removed', () => {
  const big = { prFiles: [{ filename: 'apps/web/big.ts', status: 'modified' }] };
  refused(run(both(without(BASE, 'a.two'), insert(BASE, 6, 'pr.new')), big), /no patch.*big\.ts/);
  assert.equal(run(both(insert(BASE, 1, 'main.new'), insert(BASE, 6, 'pr.new')), big).ok, true);
});

test('parser: unaccounted entry, empty catalogue, missing version, git missing', () => {
  for (const raw of [['  unquoted: "x",'], ['   "odd.indent": "x",'], ['  ...other,'], ['  "a": "x", "b": "y",'], ['  "no.value":'], ['  /* x */']]) {
    assert.ok(parseCatalogue(catalogue(BASE, 'uk', raw)).error, raw[0]);
  }
  assert.ok(parseCatalogue(catalogue([])).error);
  assert.ok(parseCatalogue('').error);
  assert.equal(parseCatalogue(catalogue(['a', 'long.b'], 'en', ['  // note', ''])).keys.length, 2);
  const c = both(insert(BASE, 1, 'main.new'), insert(BASE, 6, 'pr.new'));
  refused(textsMerge({ catalogues: c, mainFiles: [], prFiles: [] }, { gitBin: '/nonexistent/git' }), /git merge-file failed/);
  delete c[EN].main;
  refused(run(c), /missing/);
});

const HEAD = 'a'.repeat(40);
const MAIN = 'c'.repeat(40);
const MB = 'd'.repeat(40);

function world({ main = insert(BASE, 1, 'main.new'), head = insert(BASE, 6, 'pr.new'), extra = [], total = 1, fail = false, status = 'modified', changed } = {}) {
  const prFiles = [...TEXT_CATALOGUES, ...extra].map((filename) => ({ filename, status: 'modified', additions: 1, deletions: 0, patch: '+x' }));
  const mainFiles = [...TEXT_CATALOGUES, ...extra].map((filename) => ({ filename, status, patch: '+x' }));
  const content = { [MB]: BASE, [MAIN]: main, [HEAD]: head };
  const calls = [];
  const gh = async (args) => {
    const p = args[0];
    calls.push(p);
    if (/\/pulls\/\d+$/.test(p)) return JSON.stringify({ head: { sha: HEAD }, labels: [], body: '', mergeable_state: 'clean', changed_files: changed ?? prFiles.length, base: { repo: { owner: { login: 'owner' } } } });
    if (p.includes('/reviews')) return JSON.stringify([[{ id: 1, commit_id: HEAD, body: 'Verdict: Ready', submitted_at: '2026-12-31T10:00:00Z', state: 'COMMENTED', user: { login: 'owner' } }]]);
    if (p.includes('/check-runs')) return JSON.stringify([{ check_runs: [{ name: 'web', status: 'completed', conclusion: 'success' }] }]);
    if (p.includes('/compare/')) return JSON.stringify({ files: mainFiles, merge_base_commit: { sha: MB }, total_commits: total, commits: [{ sha: MAIN }] });
    if (p.includes('/contents/')) {
      if (fail) throw new Error('gh api: HTTP 500');
      assert.ok(args.includes('Accept: application/vnd.github.raw+json'));
      const [, filename, sha] = /contents\/(.+)\?ref=(\w+)$/.exec(p);
      return catalogue(content[sha], filename === UK ? 'uk' : 'en');
    }
    if (p.includes('/files')) return JSON.stringify([prFiles]);
    if (p.includes('/comments')) return JSON.stringify([[]]);
    throw new Error(`unexpected ${p}`);
  };
  return { gh, calls };
}
const syncOf = async (over) => {
  const { gh, calls } = world(over);
  const r = await evaluate(7, { gh, sleep: async () => {} });
  return { line: r.lines.find((l) => /sync/.test(l)), ready: r.ready, calls };
};

test('evaluate: texts merge cleanly -> no sync, READY', async () => {
  const r = await syncOf();
  assert.equal(r.line, `ok   no sync needed (texts of both sides merge cleanly: ${BASE.length + 2} keys)`);
  assert.equal(r.ready, true);
});

test('evaluate: every doubt is a sync', async () => {
  const cases = [
    [{ fail: true }, /HTTP 500/],
    [{ total: 2 }, /main's commit list is incomplete/],
    [{ status: 'renamed' }, /renamed/],
    [{ changed: 9 }, /PR files list is truncated/],
    [{ main: insert(BASE, 6, 'main.new') }, /conflict/],
  ];
  for (const [over, re] of cases) {
    const r = await syncOf(over);
    assert.match(r.line, /^FAIL sync: packages\/i18n\/src\/messages\/uk\.ts \(PR file\)/);
    assert.match(r.line, re);
    assert.ok(!r.line.includes('no sync needed'));
    assert.equal(r.ready, false);
  }
});

test('evaluate: another shared file keeps the plain sync and reads no texts', async () => {
  const r = await syncOf({ extra: ['apps/web/a.ts'] });
  assert.match(r.line, /^FAIL sync: .*apps\/web\/a\.ts \(PR file\)$/);
  assert.ok(!r.calls.some((c) => c.includes('/contents/')));
});
