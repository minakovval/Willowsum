// PRC-02 (owner, 2026-12-04, docs/decisions/log/2026-12-04-dashboard-publish.md): the progress page publishes the
// process dashboard blocks of `tools/token-report dashboard --format json` — CI stages dashboard.json and pushes it to
// gh-pages; the page renders every block as text (GitHub issue titles are untrusted) and «немає даних» without the file.
// Synthetic fixtures only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import vm from 'node:vm';

const ROOT = new URL('../../../', import.meta.url).pathname;
const PAGE = fs.readFileSync(path.join(ROOT, 'tools/progress-dashboard/index.html'), 'utf8');
const WF = fs.readFileSync(path.join(ROOT, '.github/workflows/progress-dashboard.yml'), 'utf8').replace(/(^|\s)#.*$/gm, '$1');
const LIB = /<script id="dash-lib">([\s\S]*?)<\/script>/.exec(PAGE)[1];
const D = (() => {
  const ctx = {};
  vm.runInNewContext(`${LIB};this.D = WillowsumDashboard;`, ctx);
  return ctx.D;
})();

// A stand-in for the few DOM methods the block uses. Serialising escapes text the way a browser does, so markup in a
// value shows up as &lt;…&gt; — and an element only appears when the code made one with createElement.
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function fakeDoc() {
  const made = [];
  const node = (tag) => {
    const n = {
      tag, children: [], attrs: {}, className: '',
      appendChild(c) { this.children.push(c); return c; },
      removeChild(c) { this.children.splice(this.children.indexOf(c), 1); },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      get firstChild() { return this.children[0] ?? null; },
      set innerHTML(_) { throw new Error('innerHTML used'); },
    };
    made.push(n);
    return n;
  };
  return {
    made,
    createElement: node,
    createTextNode: (text) => ({ text: String(text) }),
  };
}
const html = (n) => (n.text !== undefined ? esc(n.text) : `<${n.tag}${n.className ? ` class="${n.className}"` : ''}>${n.children.map(html).join('')}</${n.tag}>`);
const textOf = (n) => (n.text !== undefined ? n.text : n.children.map(textOf).join(''));

const EVIL = '<img src=x onerror=alert(1)> Збій \\| імпорту & <script>x</script>';
const FIXTURE = {
  schema: 1,
  asOf: '2026-12-04T10:00:00Z',
  blocks: [
    { id: 'waiting', title: 'Чекає на вас', markdown: ['Джерело — реєстр.', '', '| Q | Тип | Днів | Питання |', '| --- | --- | ---: | --- |', '| Q-900 | Р | 3 | Синтетичне **питання** про `budget`? |', '', '**Роботи без власника менше ніж на тиждень**'] },
    { id: 'a', title: 'Дашборд «В» а): ціна SP, залишок, калібрування', markdown: ['## Залишок', '', '- У SP: 12 (відкритих рядків плану 3 з 5).', '- У пунктах PoC: 40.'] },
    { id: 'b', title: 'Дашборд «В» б): частки токенів, курс ліміту, прогнози', markdown: ['## Курс «токени за 1 % ліміту»', '', 'Немає даних: знімків немає.'] },
    { id: 'exit-poc', title: 'Чек-лист умов завершення PoC 2–6', markdown: ['| Умова | Статус |', '| --- | --- |', '| 6. Локальну базу можна зберегти | вручну |'] },
    { id: 'defects', title: 'Дефекти', markdown: ['| Серйозність | Issue | Днів | Назва |', '| --- | ---: | ---: | --- |', `| S1 | #9001 | 2 | ${EVIL} |`] },
    { id: 'tech-debt', title: 'Техборг', markdown: ['Відкрито: 2 issues, 5 SP.'] },
  ],
};

describe('PRC-02 (owner, 2026-12-04): CI publishes dashboard.json', () => {
  const build = /^ {2}build:\n((?: {4,}.*\n|\s*\n)*)/m.exec(WF)[1];
  const publish = /^ {2}publish:\n((?: {4,}.*\n|\s*\n)*)/m.exec(WF)[1];
  it('build writes it with token-report dashboard --format json from the repository inputs, into the artifact folder', () => {
    assert.match(build, /node tools\/token-report\/index\.mjs dashboard --format json --jsonl docs\/metrics\/token-report\.jsonl /);
    for (const arg of ['--plans docs/plans', '--plan latest', '--history "$RUNNER_TEMP/site/history.json"', '--events tools/progress-dashboard/events.json',
      '--limits docs/metrics/limit-snapshots.jsonl', '--forecasts docs/metrics/forecast-journal.jsonl', '--coverage "$RUNNER_TEMP/site/coverage.json"',
      '--register docs/plans/owner-questions-later.md', '--releases docs/plans/releases.md', '--github > "$RUNNER_TEMP/site/dashboard.json"']) {
      assert.ok(build.includes(arg), arg);
    }
    // The plan is the newest wave (#1060): the dashboard's own `--plan latest` (poc-wave-N.md and wave-N.md), not a
    // shell pick that sees only one name form.
    assert.doesNotMatch(build, /ls docs\/plans|sort -V|plan="/);
    assert.equal([...build.matchAll(/--plan\b/g)].length, 1);
    // The artifact uploads the whole folder, so the file is in it.
    assert.match(build, /path: \$\{\{ runner\.temp \}\}\/site\/\n/);
    // Full history and tags for the register dates and `release-poc`.
    assert.match(build, /fetch-depth: 0\n/);
  });
  it('publish checks, copies and adds it next to the page', () => {
    assert.match(publish, /test -s "\$RUNNER_TEMP\/site\/dashboard\.json"\n/);
    assert.match(publish, /cp [^\n]*"\$RUNNER_TEMP\/site\/dashboard\.json" [^\n]*pages\/\n/);
    assert.match(publish, /git add [^\n]*\bdashboard\.json\b/);
  });
});

describe('PRC-02 (owner, 2026-12-04): the page renders the dashboard blocks', () => {
  it('fetches dashboard.json next to the page and renders it on every refresh', () => {
    assert.match(PAGE, /var DASHBOARD = 'dashboard\.json';/);
    assert.match(PAGE, /loadDashboard\(\);/);
    assert.match(PAGE, /<div class="dashblocks" id="dash"/);
  });
  it('renders each block as its own section with its title, tables, lists and paragraphs', () => {
    const doc = fakeDoc();
    const box = doc.createElement('div');
    D.render(doc, box, D.check(FIXTURE), 'Дані на 4 грудня');
    assert.equal(box.children.length, 6);
    assert.deepEqual(box.children.map((s) => s.tag), Array(6).fill('section'));
    assert.deepEqual(box.children.map((s) => textOf(s.children[0])), FIXTURE.blocks.map((b) => b.title));
    const [waiting, a, b, exit, defects, debt] = box.children.map(html);
    assert.match(waiting, /<th>Q<\/th><th>Тип<\/th><th class="num">Днів<\/th><th>Питання<\/th>/);
    assert.match(waiting, /<td>Синтетичне <b>питання<\/b> про <code>budget<\/code>\?<\/td>/);
    assert.match(waiting, /<p><b>Роботи без власника менше ніж на тиждень<\/b><\/p>/);
    assert.match(a, /<h3>Залишок<\/h3><ul><li>У SP: 12/);
    assert.match(b, /<p>Немає даних: знімків немає\.<\/p>/);
    assert.match(exit, /<td>6\. Локальну базу можна зберегти<\/td><td>вручну<\/td>/);
    assert.match(defects, /<td class="num">#9001<\/td>/);
    assert.match(debt, /<p>Відкрито: 2 issues, 5 SP\.<\/p>/);
    assert.ok(box.children.every((s) => textOf(s).endsWith('Дані на 4 грудня')));
  });
  it('an issue title with HTML stays text: no element is made from it, «\\|» is one cell', () => {
    const doc = fakeDoc();
    const box = doc.createElement('div');
    D.render(doc, box, D.check(FIXTURE), null);
    const defects = html(box.children[4]);
    assert.ok(defects.includes('<td>&lt;img src=x onerror=alert(1)&gt; Збій | імпорту &amp; &lt;script&gt;x&lt;/script&gt;</td>'), defects);
    assert.equal(doc.made.filter((n) => n.tag === 'img' || n.tag === 'script').length, 0);
    // Only the tags of the safe subset are ever created.
    const tags = new Set(doc.made.map((n) => n.tag));
    for (const t of tags) assert.ok(['div', 'section', 'h2', 'h3', 'p', 'ul', 'li', 'b', 'code', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'details', 'summary'].includes(t), t);
    assert.doesNotMatch(LIB, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  });
  it('the new blocks stand right under the coverage card, before «Що робиться зараз» and the older blocks (owner, 2026-12-04)', () => {
    const at = (re) => { const m = re.exec(PAGE); assert.ok(m, String(re)); return m.index; };
    const cov = at(/<section aria-labelledby="h-cov">/), dash = at(/<div class="dashblocks" id="dash"/), now = at(/<section aria-labelledby="h-now">/);
    assert.ok(cov < dash && dash < now, 'coverage → dashboard blocks → «Що робиться зараз»');
    for (const older of ['h-feat', 'h-pace', 'h-eff']) assert.ok(dash < at(new RegExp(`<section aria-labelledby="${older}"`)), older);
    // The coverage card no longer shares a row with «Що робиться зараз»: nothing sits between it and the blocks.
    assert.match(PAGE, /<p class="note src" id="covsrc">&nbsp;<\/p>\n {2}<\/section>\s*(?:<!--(?:(?!-->)[\s\S])*-->\s*)?<div class="dashblocks" id="dash"/);
    // The blocks come in the order of dashboard.json: «Чекає на вас», «В» а), б), the checklist, «Дефекти», «Техборг».
    const doc = fakeDoc();
    const box = doc.createElement('div');
    D.render(doc, box, D.check(FIXTURE), null);
    assert.deepEqual(box.children.map((s2) => s2.attrs['aria-labelledby']), ['h-dash-waiting', 'h-dash-a', 'h-dash-b', 'h-dash-exit-poc', 'h-dash-defects', 'h-dash-tech-debt']);
  });
  it('«<details><summary>…</summary>» … «</details>» lines become a closed details element; the summary and body stay text', () => {
    const md = ['Не в ціні: 3 PR — no SP in the PR body: 2, no author tokens: 1.', '', `<details><summary>Усі 3 PR поза ціною ${EVIL}</summary>`, '', '#1 (no SP in the PR body); #2 (no SP in the PR body); #3 (no author tokens).', '', '</details>', '', 'Після.'];
    const doc = fakeDoc();
    const box = doc.createElement('div');
    D.render(doc, box, D.check({ schema: 1, blocks: [{ id: 'a', title: 'A', markdown: md }] }), null);
    const out = html(box.children[0]);
    assert.ok(out.includes('<p>Не в ціні: 3 PR — no SP in the PR body: 2, no author tokens: 1.</p><details><summary>Усі 3 PR поза ціною &lt;img src=x onerror=alert(1)&gt;'), out);
    assert.ok(out.includes('</summary><p>#1 (no SP in the PR body); #2 (no SP in the PR body); #3 (no author tokens).</p></details><p>Після.</p>'), out);
    const det = doc.made.find((n) => n.tag === 'details');
    assert.equal(det.attrs.open, undefined, 'closed by default');
    assert.equal(doc.made.filter((n) => n.tag === 'img' || n.tag === 'script').length, 0);
    // Without its closing line the marker is plain text, not an open element swallowing the rest of the block.
    const doc2 = fakeDoc();
    const box2 = doc2.createElement('div');
    D.render(doc2, box2, D.check({ schema: 1, blocks: [{ id: 'a', title: 'A', markdown: ['<details><summary>x</summary>', '', 'тіло'] }] }), null);
    assert.equal(doc2.made.filter((n) => n.tag === 'details').length, 0);
    assert.ok(html(box2.children[0]).includes('<p>&lt;details&gt;&lt;summary&gt;x&lt;/summary&gt;</p><p>тіло</p>'), html(box2.children[0]));
  });
  it('a missing or broken file gives one «немає даних» card, not a broken page', () => {
    for (const bad of [null, {}, { schema: 2, blocks: FIXTURE.blocks }, { schema: 1, blocks: [] }, { schema: 1, blocks: [{ id: 'x', title: 1, markdown: [] }] }, { schema: 1, blocks: [{ id: 'x', title: 't', markdown: [7] }] }]) {
      assert.equal(D.check(bad), null, JSON.stringify(bad));
    }
    const doc = fakeDoc();
    const box = doc.createElement('div');
    box.appendChild(doc.createTextNode('Завантажую…'));
    D.render(doc, box, null, null);
    assert.equal(box.children.length, 1);
    assert.match(textOf(box.children[0]), /^Дашборд процесуНемає даних: файл dashboard\.json не знайдено/);
  });
  it('the page script turns a failed fetch or bad JSON into «немає даних»', () => {
    const fn = /function loadDashboard\(\) \{[\s\S]*?\n  \}/.exec(PAGE)[0];
    assert.match(fn, /\.then\(WillowsumDashboard\.check\)\.catch\(function \(\) \{ return null; \}\)/);
  });
});
