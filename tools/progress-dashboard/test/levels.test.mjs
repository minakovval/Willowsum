// «Дашборд розробки» D1 (docs/plans/release-dev-dashboard.md): one test per Д-item of the row.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as L from '../levels-lib.mjs';
import { STR, viewModel } from '../levels-view.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)), DIR = join(HERE, '..'), ROOT = join(DIR, '..', '..');
const th = L.loadThresholds(readFileSync(join(DIR, 'thresholds.json'), 'utf8'));
const NOW = Date.parse('2026-12-17T12:00:00Z'), MIN = 6e4;
const iso = (ms) => new Date(ms).toISOString();
const fresh = { github: iso(NOW - 5 * MIN), limit: iso(NOW - 60 * MIN) };
const SAMPLE = { today: [{ id: 'b1', title: 'Порушення', question: 'Чи щось зламано?', value: 0, unit: 'шт', have: 3, of: 4 }] };
const build = (blocks = SAMPLE, at = fresh) => L.buildLevels({ now: NOW, at, th, blocks });
const WF = readFileSync(join(ROOT, '.github', 'workflows', 'progress-dashboard.yml'), 'utf8');

describe('Д-1: no block depends on a command run by an agent', () => {
  it('every source is listed and needs no agent', () => {
    assert.deepEqual(Object.keys(L.SOURCES), ['github', 'limit']);
    for (const s of Object.values(L.SOURCES)) assert.equal(s.agent, false);
  });
  it('the files are built from state.json alone, in a clean directory without session logs', () => {
    const d = mkdtempSync(join(tmpdir(), 'lv-')); writeFileSync(join(d, 'state.json'), JSON.stringify({ asOf: iso(NOW) }));
    execFileSync('node', [join(DIR, 'levels.mjs'), '--state', join(d, 'state.json'), '--out-dir', join(d, 'out'), '--now', iso(NOW)], { cwd: d });
    assert.deepEqual(readdirSync(join(d, 'out')).sort(), ['meta.json', 'review.json', 'today.json', 'week.json']);
  });
  it('the builder reads no session log', () => {
    // D3: the one journal the builder reads is the public token-report.jsonl of docs/metrics (numbers only), not a session log
    assert.doesNotMatch(readFileSync(join(DIR, 'levels.mjs'), 'utf8').replace(/^\/\/.*$/gmu, '').replace(/'(?:token-report|change-log|limit-snapshots)\.jsonl'/gu, ''), /\.claude|transcript|sessions?\/|\.jsonl/u);
    assert.doesNotMatch(readFileSync(join(DIR, 'levels-lib.mjs'), 'utf8'), /^import /mu); // no file or network access in the pure module
  });
});

describe('Д-2: the row reaches the page within the budget', () => {
  it('publishLag: 7 minutes fits 10, 12 does not; a negative lag is not accepted', () => {
    assert.equal(L.publishLag('2026-12-17T10:00:00Z', '2026-12-17T10:07:00Z', th).ok, true);
    assert.equal(L.publishLag('2026-12-17T10:00:00Z', '2026-12-17T10:12:00Z', th).ok, false);
    assert.equal(L.publishLag('2026-12-17T10:07:00Z', '2026-12-17T10:00:00Z', th).ok, false);
  });
  it('the workflow builds on a push to main and publishes the level files in the same run', () => {
    assert.match(WF, /push:\s*\n\s*branches: \[main\]/u);
    for (const f of ['today.json', 'week.json', 'review.json', 'meta.json', 'owner.html', 'levels-view.mjs']) assert.ok(WF.includes(f), f);
  });
});

describe('Д-3: age of each source', () => {
  it('fresh sources are not stale', () => assert.deepEqual(build().meta.sources.map((s) => [s.id, s.ageMin, s.stale]), [['github', 5, false], ['limit', 60, false]]));
  it('a stale source is marked, the thresholds come from the file (2 hours and 26 hours)', () => {
    const m = build(SAMPLE, { github: iso(NOW - 121 * MIN), limit: iso(NOW - 1559 * MIN) }).meta;
    assert.deepEqual(m.sources.map((s) => s.stale), [true, false]);
    assert.equal(m.anyStale, true);
  });
  it('an unknown time is stale, not hidden; the page says so', () => {
    const m = build(SAMPLE, { github: undefined, limit: 'x' }).meta;
    assert.ok(m.sources.every((s) => s.stale && s.at === null && s.ageMin === null));
    assert.ok(viewModel('today', build().today, m, NOW).banners.some((b) => b.includes('час невідомий')));
  });
});

describe('Д-4: a failed build keeps the previous page, marked', () => {
  it('the previous files stay, ok:false, the last good time is kept, no error text', () => {
    const prev = build();
    const r = L.buildOrFallback(() => { throw new Error('secret detail ghp_abcdef123456'); }, prev, NOW + 30 * MIN, th);
    assert.equal(r.ok, false);
    assert.deepEqual(r.files.today, prev.today);
    assert.equal(r.files.meta.ok, false);
    assert.equal(r.files.meta.lastGoodAt, prev.meta.builtAt);
    assert.doesNotMatch(JSON.stringify(r.files.meta), /secret|ghp_/u);
    L.assertPublic(r.files);
  });
  it('the page shows «дані не оновлено з …» for ok:false and for an old build', () => {
    const prev = build();
    const failed = L.buildOrFallback(() => { throw new Error('x'); }, prev, NOW + MIN, th).files;
    assert.ok(viewModel('today', failed.today, failed.meta, NOW + MIN).banners[0].startsWith('дані не оновлено з 2026-12-17 12:00'));
    assert.ok(viewModel('today', prev.today, prev.meta, NOW + 131 * MIN).banners[0].startsWith('дані не оновлено з'));
    assert.deepEqual(viewModel('today', prev.today, prev.meta, NOW + 129 * MIN).banners, []);
  });
  it('without any previous file and without meta the page still says the data is not updated', () => {
    assert.deepEqual(viewModel('today', null, null, NOW).banners, [STR.notUpdated(null)]);
  });
  it('the CLI keeps the previous files when state.json is broken', () => {
    const d = mkdtempSync(join(tmpdir(), 'lv-')), run = (a) => execFileSync('node', [join(DIR, 'levels.mjs'), ...a], { cwd: d });
    writeFileSync(join(d, 'state.json'), JSON.stringify({ asOf: iso(NOW) }));
    run(['--state', 'state.json', '--out-dir', 'prev', '--now', iso(NOW)]);
    writeFileSync(join(d, 'bad.json'), '{');
    run(['--state', 'bad.json', '--prev-dir', 'prev', '--out-dir', 'out', '--now', iso(NOW + 30 * MIN)]);
    const meta = JSON.parse(readFileSync(join(d, 'out', 'meta.json'), 'utf8'));
    assert.equal(meta.ok, false); assert.equal(meta.lastGoodAt, iso(NOW));
  });
});

describe('Д-5: the build and the publication spend no tokens', () => {
  it('the workflow has no agent step and no model key', () => {
    assert.doesNotMatch(WF.replace(/#.*$/gmu, ''), /anthropic|claude|openai|api[_-]?key|\bagent\b/iu);
  });
});

describe('Д-6: one module counts for the page and for the reviewer queries', () => {
  it('the page files and the reviewer query set give the same numbers', () => {
    const f = build();
    const q = L.reviewerQueries(f);
    for (const l of L.LEVELS) assert.deepEqual(f[l].numbers, q[l]);
    assert.deepEqual(q.today, { blocks: 1, withValue: 1, have: 3, of: 4 });
  });
});

describe('Д-15 and Д-50: phone and desktop, light and dark', () => {
  const html = readFileSync(join(DIR, 'levels.html'), 'utf8');
  it('viewport, no horizontal scroll, wrapping text', () => {
    assert.match(html, /name="viewport" content="width=device-width, initial-scale=1"/u);
    assert.match(html, /html, body \{[^}]*overflow-x: hidden/u);
    assert.match(html, /overflow-wrap: anywhere/u);
    assert.doesNotMatch(html, /min-width:\s*\d{3,}px|width:\s*\d{4,}px/u);
  });
  it('light and dark themes', () => {
    assert.match(html, /color-scheme: light dark/u);
    assert.match(html, /prefers-color-scheme: dark/u);
  });
});

describe('Д-51: «Сьогодні» does not wait for the other levels', () => {
  it('three separate files, each fetched on its own and drawn when it arrives', () => {
    const f = build();
    for (const l of L.LEVELS) assert.equal(f[l].level, l);
    const html = readFileSync(join(DIR, 'levels.html'), 'utf8');
    assert.match(html, /LEVELS\.map\(\(l\) => get\(l\)\.then\(\(f\) => \{ files\[l\] = f; draw\(\); \}\)\)/u);
  });
});

describe('Д-52: Ukrainian, terms as in the data cards', () => {
  it('the three levels carry the names of the card; the page language is uk', () => {
    assert.deepEqual(Object.values(STR.levels), ['Сьогодні', 'Тиждень', 'Розбір']);
    assert.match(readFileSync(join(DIR, 'levels.html'), 'utf8'), /<html lang="uk">/u);
    assert.equal(STR.partial(3, 4), 'є для 3 із 4');
  });
});

describe('Д-53: calculation is in pure functions, the page only draws', () => {
  it('the page script does no arithmetic on data and has no network call but the level files', () => {
    const script = readFileSync(join(DIR, 'levels.html'), 'utf8').match(/<script type="module">([\s\S]*)<\/script>/u)[1];
    assert.doesNotMatch(script, /\.reduce\(|\.sort\(|Math\.|Date\.parse|new Date/u);
    assert.deepEqual([...script.matchAll(/get\('(\w+)'\)/gu)].map((m) => m[1]).sort(), ['meta']);
  });
  it('the same input gives the same files', () => assert.deepEqual(build(), build()));
});

describe('Д-54: every frame handles empty and incomplete data', () => {
  for (const l of L.LEVELS) it(`${l}: missing file, empty blocks, partial block`, () => {
    const m = build().meta;
    assert.equal(viewModel(l, null, m, NOW).state, 'missing');
    assert.equal(viewModel(l, {}, m, NOW).state, 'missing');
    assert.equal(viewModel(l, { level: l, blocks: [] }, m, NOW).state, 'empty');
    const p = viewModel(l, { level: l, builtAt: iso(NOW), blocks: [{ title: 'А', value: 1, have: 3, of: 4 }, { title: 'Б' }] }, m, NOW);
    assert.equal(p.state, 'partial');
    assert.equal(p.rows[0].mark, 'є для 3 із 4');
    assert.equal(p.rows[1].value, null);
  });
  it('the empty frames are what D1 builds', () => {
    const f = build({});
    for (const l of L.LEVELS) assert.deepEqual(f[l].blocks, []);
    assert.deepEqual(f.today.numbers, { blocks: 0, withValue: 0, have: 0, of: 0 });
  });
});

describe('Д-55: thresholds change without a code change', () => {
  it('a different threshold file changes the verdict, the code is the same', () => {
    const at = { github: iso(NOW - 30 * MIN), limit: fresh.limit };
    const strict = L.loadThresholds({ ...th, sourceMaxAgeMin: { ...th.sourceMaxAgeMin, github: 10 } });
    assert.equal(L.buildLevels({ now: NOW, at, th, blocks: {} }).meta.anyStale, false);
    assert.equal(L.buildLevels({ now: NOW, at, th: strict, blocks: {} }).meta.anyStale, true);
  });
  it('a threshold file without a source is refused', () => assert.throws(() => L.loadThresholds({ sourceMaxAgeMin: { github: 1 }, pageMaxAgeMin: 1, publishBudgetMin: 1 })));
});

describe('Д-56: the README describes the level files', () => {
  it('names every file and the page', () => {
    const r = readFileSync(join(DIR, 'README.md'), 'utf8');
    for (const f of [...Object.values(L.FILES), 'levels.html', 'levels-lib.mjs', 'thresholds.json']) assert.ok(r.includes(f), f);
  });
});

describe('Д-57: the public data holds nothing forbidden (П8)', () => {
  it('the built files pass', () => assert.deepEqual(L.publicProblems(build()), []));
  const plant = (mutate) => { const f = structuredClone(build()); mutate(f); return L.publicProblems(f); };
  it('fails on a planted field in a file, a block, a source and meta', () => {
    assert.ok(plant((f) => { f.today.email = 'a'; }).length);
    assert.ok(plant((f) => { f.today.blocks[0].note = 'x'; }).length);
    assert.ok(plant((f) => { f.meta.sources[0].host = 'x'; }).length);
    assert.ok(plant((f) => { f.meta.token = 'x'; }).length);
    assert.ok(plant((f) => { f.extra = {}; }).length);
  });
  it('fails on a forbidden value even in an allowed field', () => {
    for (const v of ['me@example.com', 'ghp_abcdefghijkl', 'github_pat_abcdefgh12', 'ocid1.instance.oc1.eu-frankfurt-1.abc', '10.0.12.7', '/home/user/x', 'session.jsonl', 'transcript', 'someone/private-repo', 'https://evil.example/x', 'я'.repeat(121)])
      assert.ok(plant((f) => { f.today.blocks[0].title = v; }).length, v);
  });
  it('lets through numbers, dates, PR numbers and links to this repository', () => {
    assert.deepEqual(plant((f) => { Object.assign(f.today.blocks[0], { title: 'PR #1868', prs: [1868], href: 'https://github.com/minakovval/Willowsum/pull/1868', state: 'ok' }); }), []);
  });
  it('the CLI refuses to write a polluted file', () => {
    // the token is assembled at run time so that the secret scanner does not read the test as a leak
    const week = { ...build().week, blocks: [{ id: 'b', title: ['sk', 'abcdef123456'].join('-') }] };
    assert.throws(() => L.assertPublic({ ...build(), week }), /public data.*service token/u);
  });
});
