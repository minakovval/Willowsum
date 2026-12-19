// «Дашборд розробки» D7 (docs/plans/release-dev-dashboard.md, умова виходу 3 і 4): the 18 current blocks move by the table «Чинні 18 блоків»,
// the new page is the main page, the old page is gone. One assertion per block of the table, on the level files built by the CLI.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { publicProblems } from '../levels-lib.mjs';
import { resourcesView } from '../levels-view.mjs';
import { cloudBlock, reviewBlocks } from '../levels-d7.mjs';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..'), ROOT = join(DIR, '..', '..');
const card = readFileSync(join(ROOT, 'docs', 'plans', 'release-dev-dashboard.md'), 'utf8');
const wf = readFileSync(join(ROOT, '.github', 'workflows', 'progress-dashboard.yml'), 'utf8');
const NOW = '2026-12-18T12:00:00Z';

// the table «Чинні 18 блоків» of the card: [the cells «Чинний блок», «Куди»]
const table = (() => {
  const body = card.split('## Чинні 18 блоків')[1].split('\n## ')[0];
  return body.split('\n').filter((l) => l.startsWith('|')).slice(2).map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));
})();
const titles = table.flatMap(([from]) => [...from.matchAll(/«([^»]+)»/gu)].map((m) => m[1]));

const built = (() => {
  const d = mkdtempSync(join(tmpdir(), 'lv7-'));
  const state = JSON.parse(readFileSync(join(DIR, 'test', 'fixtures', 'state-probe.json'), 'utf8'));
  writeFileSync(join(d, 'state.json'), JSON.stringify({ ...state, asOf: NOW }));
  writeFileSync(join(d, 'j.jsonl'), 'null\nnot json\n'); // a null and a broken line of the journal must not stop the build
  execFileSync('node', [join(DIR, 'levels.mjs'), '--state', join(d, 'state.json'), '--out-dir', join(d, 'out'), '--now', NOW, '--journal', join(d, 'j.jsonl'), '--facts', join(d, 'j.jsonl')], { cwd: d });
  const f = (n) => JSON.parse(readFileSync(join(d, 'out', `${n}.json`), 'utf8'));
  return { today: f('today'), week: f('week'), review: f('review'), meta: f('meta') };
})();
const has = (level, id) => built[level].blocks.some((b) => b.id === id);
const owner = readFileSync(join(DIR, 'owner.html'), 'utf8');

describe('D7: «Чинні 18 блоків» — each one is where the table puts it (Q-084, блок В)', () => {
  it('the table of the card lists 18 blocks', () => {
    assert.equal(titles.length, 18);
    assert.equal(new Set(titles).size, titles.length);
  });
  const where = {
    'Що потрібно від вас': () => has('today', 'd10-owner'),
    'Питання власнику': () => built.today.blocks.find((b) => b.id === 'd10-owner').parts.some((p) => p.startsWith('питань')),
    'Рішення агентів без вашого схвалення': () => built.today.blocks.find((b) => b.id === 'd10-owner').parts.some((p) => p.startsWith('рішень без схвалення')),
    'Застряглі PR': () => has('today', 'd11-broken'),
    'Тижневий ліміт і прогноз релізів': () => has('today', 'd12-limit') && has('week', 'd29-limit'),
    'Релізи: стан і прогноз': () => built.week.blocks.some((b) => /^d28-(?!current|scope|cloud)/u.test(b.id)),
    'Поточний реліз': () => has('today', 'd13-release') && has('week', 'd28-current'),
    'Що змінилось в обсязі релізів': () => has('week', 'd28-scope'),
    'Темп і запас роботи': () => has('week', 'd28-current') && has('week', 'd29-accuracy'),
    'Куди йдуть ресурси': () => built.week.resources.periods.every((p) => Array.isArray(p.groups) && p.lead && p.process),
    'Гроші без результату': () => has('week', 'd25-rework'),
    'Якість': () => ['d24-second', 'd24-remarks', 'd24-defects', 'd24-syncs'].every((id) => has('week', id)),
    'Наскільки можна вірити цифрам': () => has('today', 'd14-trust') && has('week', 'd31-complete'),
    'Що змінилося': () => resourcesView(built.week.resources, 'day').periods.length === 2 && built.week.resources.periods.map((p) => p.id).join() === 'day,week',
    'Аркуш перегляду партії': () => built.review.blocks.some((b) => b.id === 'd7-batch' && b.href === 'owner.html#batch') && /id="batch"/u.test(owner),
    'Що нового в продукті': () => built.review.blocks.some((b) => b.id === 'd7-news' && b.href === 'owner.html#news') && /id="news"/u.test(owner),
    'Ризики': () => has('today', 'd11-broken') && has('week', 'd27-violations'),
    'Хмара': () => { const i = built.week.blocks.findIndex((b) => b.id === 'd28-cloud' && b.title === 'Хмара');
      return i > 0 && /^d28-/u.test(built.week.blocks[i - 1].id); }, // one line in «Релізи» (В3): right after the release rows
  };
  for (const t of Object.keys(where)) {
    it(`«${t}» is in the page where the card says`, () => {
      assert.ok(titles.some((x) => x === t || x.startsWith(t)), `the card names «${t}»`);
      assert.ok(where[t](), t);
    });
  }
  it('every block of the card has an assertion above', () => {
    for (const t of titles) assert.ok(Object.keys(where).some((k) => t.startsWith(k)), t);
  });
  it('the public-data composition holds for the new blocks (Д-57)', () => {
    assert.deepEqual(publicProblems(built), []);
  });
});

describe('D7: «Хмара» is one line among the releases (В3), the two blocks of «Розбір» lead to the owner page', () => {
  const STATE = { current: { key: 'accounts' }, releases: [{ n: 4, key: 'accounts' }, { n: 8, key: 'cloud' }], cloud: { status: 'not-deployed', release: { n: 8 } } };
  it('says how many releases are left before the first deployment', () => {
    const b = cloudBlock(STATE);
    assert.equal(b.value, 4);
    assert.deepEqual(b.parts, ['не розгорнуто, через 4 релізів']);
  });
  it('a deployed cloud reads «розгорнуто»; no cloud release or an unknown current release is «немає даних», never 0', () => {
    assert.equal(cloudBlock({ ...STATE, cloud: { status: 'deployed', release: { n: 8 } } }).state, 'розгорнуто');
    assert.equal(cloudBlock({}).value, null);
    assert.equal(cloudBlock(null).value, null);
    assert.equal(cloudBlock({ ...STATE, current: { key: 'x' } }).value, null);
  });
  it('the batch and the news blocks carry a count, or «немає даних» without the state fields', () => {
    const [b, n] = reviewBlocks({ batch: { counts: { open: 3 } }, shots: [{}, {}] });
    assert.deepEqual([b.value, n.value], [3, 2]);
    const [b0, n0] = reviewBlocks({});
    assert.deepEqual([b0.value, n0.value], [null, null]);
  });
});

describe('D7: the new page is the main page, the old one is removed (Q-085)', () => {
  const lists = () => [wf.split('\n').filter((l) => /^ +cp tools\/progress-dashboard\//u.test(l)).join('\n'), ...['test -s ', 'cp "', 'git add '].map((p) => wf.split('\n').filter((l) => l.trim().startsWith(p)).join('\n'))];
  it('index.html is levels.html and owner.html is published next to it; legacy.html and next.html are not', () => {
    assert.match(wf, /cp tools\/progress-dashboard\/levels\.html "\$RUNNER_TEMP\/site\/index\.html"/u);
    assert.match(wf, /cp tools\/progress-dashboard\/owner\.html "\$RUNNER_TEMP\/site\/owner\.html"/u);
    assert.doesNotMatch(wf.replace(/^\s*#.*$/gmu, ''), /legacy\.html|next\.html|progress-dashboard\/index\.html/u);
  });
  it('the old page file is gone', () => {
    assert.equal(existsSync(join(DIR, 'index.html')), false);
    assert.equal(existsSync(join(DIR, 'legacy.html')), false);
  });
  it('the four publish lists carry the same files and name every module the page imports', () => {
    const imports = (f) => [...readFileSync(join(DIR, f), 'utf8').matchAll(/from '\.\/([\w.-]+\.mjs)'/gu)].map((m) => m[1]);
    for (const m of new Set([...imports('levels.html'), ...imports('levels-view.mjs')])) {
      for (const l of lists().slice(1)) assert.ok(l.includes(m), `${m} missing in a publish list`);
    }
    for (const l of lists().slice(1)) assert.ok(l.includes('owner.html') && l.includes('index.html'));
  });
  it('the workflow keeps minimal permissions: none at the top, write only in publish', () => {
    assert.match(wf, /^permissions: \{\}$/mu);
    assert.equal([...wf.matchAll(/contents: write/gu)].length, 2); // the comment and the publish job
  });
});
