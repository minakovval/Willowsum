// The escaping probe of the owner's page (#1291, follow-up of #1284; PRC-02, owner 2026-12-06).
// owner.html renders state.json, and with the owner's key the GitHub API answers, mostly through innerHTML. The probe
// renders the page in jsdom twice: once with a plain suffix added to every text field of state.json and of the API
// answers, once with a hostile one (`<i data-pwn>`, a `"` that would close an attribute, `&amp;`). Escaping holds when
// the two pages have the same elements and attributes and the hostile text shows as text.
// jsdom is a dev dependency of the root (29.1.1); this file is not a *.test.mjs, so the install-free CI step skips it
// and the `web` job runs it after `pnpm install`: node --test tools/progress-dashboard/test/owner-escape.dom.mjs
import { before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';
// The page's views (periods, scope in SP, the PoC forecast row) run with this probe, in the same CI step (#1310).
import './owner-views.dom.mjs';
import './batch-sheet.dom.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PAGE = readFileSync(join(HERE, '..', 'owner.html'), 'utf8');
// A state.json of the real shape: arrays cut to 3 items, every free text replaced by «Текст N».
const STATE = JSON.parse(readFileSync(join(HERE, 'fixtures', 'state-probe.json'), 'utf8'));
// Every call of esc() in the page, numbered in order, with its line: the probe runs a copy of the page in which each call
// first records its number, to see which escaping sites the fixture reaches (#1295). The copy only adds those records.
const ESC_SITES = [], ESC_CALL = /(?<![\w.$])esc\(/gu;
const PAGE_RUN = PAGE.replace(ESC_CALL, (m, at) => {
  ESC_SITES.push(PAGE.slice(0, at).split('\n').length);
  return `(__escHit(${ESC_SITES.length - 1}), esc)(`;
});

// PLAIN keeps the spaces of HOSTILE: an answer key ends at a space (keys are space-separated in the issue body).
const HOSTILE = '<i data-pwn>" data-pwn="&amp;', PLAIN = HOSTILE.replace(/[^ ]/gu, 'z');
// Not suffixed: dates (the page parses them), numbers in text, the enumerations the page looks up in its own tables,
// and `repo`, which the page checks for the owner/name shape (the run with the key breaks it on purpose).
// `before` / `after` (B2) are snapshot addresses the build and the page check against raw.githubusercontent.com of the repository; a tainted one would only be rejected.
// `why` is an enumeration only in a stuck PR (owner, lead, ci, idle); a day's `why` is free text and is suffixed (sec review #1294).
const DATE = /^\d{4}-\d\d-\d\d/u, NUM = /^[\d\s.,%+−–-]*$/u, ENUM = new Set(['kind', 'status', 'cat', 'repo', 'before', 'after']), WHY = new Set(['owner', 'lead', 'ci', 'idle']);
const taint = (v, sfx, k) => {
  if (Array.isArray(v)) return v.map((x) => taint(x, sfx, k));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([kk, x]) => [kk, taint(x, sfx, kk)]));
  return typeof v !== 'string' || DATE.test(v) || NUM.test(v) || ENUM.has(k) || (k === 'why' && WHY.has(v)) ? v : v + sfx;
};
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

async function render(sfx, { key = false, hoursLater = 0, broken = false } = {}) {
  const errors = [], sinks = new Set(), calls = [], escHits = new Set();
  let posts = 0, errText = '';
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => { if (!/Not implemented: Window's scrollTo/u.test(e.message)) errors.push(e.message); });
  const state = { ...taint(STATE, sfx), ...(key ? { repo: 'evil"/x<i data-pwn>' } : {}), ...(broken ? { scope: { error: `git log failed${sfx}` } } : {}) };
  // the forecast history is keyed by release key, and keys carry the suffix in the tainted state: so do the history's,
  // and the runs with the key also carry what each point was computed from (`why`), the runs without it do not
  const sk = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k + sfx, v]));
  state.fcHistory = state.fcHistory.map((h) => ({ date: h.date, rel: sk(h.rel), ...(key ? { why: { sp: sk({ accounts: 20, import: 280 }), before: sk({ accounts: 0, import: 20 }), spw: 400 } } : {}) }));
  const issue = (n, state) => ({ number: n, title: `Відповідь ${n}${sfx}`, state, created_at: '2026-12-05T10:00:00Z', closed_at: null, comments: 0, body: `<!-- owner-key: q:Q-0${n} -->` });
  const dom = new JSDOM(PAGE_RUN, { runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://owner.example/', virtualConsole: vc,
    beforeParse(w) {
      w.setInterval = () => 0; // the live refresh (owner-views.dom.mjs tests it) would keep the process alive and redraw mid-probe
      w.__escHit = (k) => escHits.add(k);
      if (key) w.localStorage.setItem('willowsum-dash-token', 'github_pat_probe');
      // a visit 48 hours before the build: one question and the status of a release changed since, so «since your last
      // visit» lists them (the question that went away carries the suffix too)
      // (ids and keys carry the suffix, as they do in the tainted state.json)
      if (!key) w.localStorage.setItem('willowsum-dash-visit', JSON.stringify({ seen: { at: STATE.asOf, cur: STATE.current.key + sfx, spDone: STATE.current.spDone - 2,
        qs: [`Q-900${sfx}`, ...STATE.questions.slice(1).map((q) => q.id + sfx)], pct: 0.5, st: { [`poc${sfx}`]: 'active' } } }));
      // the clock stands still: the build time of the fixture, or two days later (the «data are stale» banner)
      const NOW = Date.parse(STATE.asOf) + hoursLater * 36e5, RealDate = w.Date;
      w.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [NOW])); } static now() { return NOW; } };
      w.Element.prototype.scrollIntoView = () => {}; // not in jsdom; the page scrolls to a question the owner opens
      w.Element.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 300, right: 800, bottom: 300, x: 0, y: 0 });
      const d = Object.getOwnPropertyDescriptor(w.Element.prototype, 'innerHTML');
      // every HTML sink the page uses is recorded: innerHTML by the element's id, insertAdjacentHTML and outerHTML by
      // the method and the element's id or class
      const label = (el) => el.id || el.className?.baseVal || el.className || el.tagName;
      Object.defineProperty(w.Element.prototype, 'innerHTML', { ...d, set(v) { sinks.add(label(this)); d.set.call(this, v); } });
      const o = Object.getOwnPropertyDescriptor(w.Element.prototype, 'outerHTML');
      Object.defineProperty(w.Element.prototype, 'outerHTML', { ...o, set(v) { sinks.add(`outerHTML:${label(this)}`); o.set.call(this, v); } });
      const ins = w.Element.prototype.insertAdjacentHTML;
      w.Element.prototype.insertAdjacentHTML = function (pos, v) { sinks.add(`insertAdjacentHTML:${label(this)}`); return ins.call(this, pos, v); };
      w.fetch = async (url, opt = {}) => {
        calls.push(url);
        if (url === 'state.json') return { ok: true, json: async () => structuredClone(state) };
        // a broken API: GitHub answers 500 with a hostile message to every request
        if (broken) return { ok: false, status: 500, json: async () => ({ message: `Server Error${sfx}` }) };
        if (url === 'https://api.github.com/user') return { ok: true, json: async () => ({ login: `owner${sfx}` }) };
        // the owner's own issues (#1298): two answers, labelled or not, and one issue without an answer key
        if (/^https:\/\/api\.github\.com\/repos\/[\w.-]+\/[\w.-]+\/issues\?creator=/u.test(url)) return { ok: true, json: async () => [issue(1, 'open'), issue(2, 'closed'), { ...issue(4, 'open'), body: `no key${sfx}` }] };
        // the first send is refused with a hostile message, the second for the key's access (the «Замінити ключ» offer),
        // the third one goes through
        if (opt.method === 'POST') { const n = posts++; return n === 0 ? { ok: false, status: 422, json: async () => ({ message: `Validation Failed${sfx}` }) } : n === 1 ? { ok: false, status: 403, json: async () => ({ message: `Forbidden${sfx}` }) } : { ok: true, json: async () => ({ number: 3 }) }; }
        throw new Error(`unexpected fetch ${url}`);
      };
    } });
  const w = dom.window, doc = w.document;
  await tick(200);
  // the interactions that write HTML: the chart's tabs and hover, a day of the chart, the folds, the question filter
  for (const sel of ['#gtabs button', '#stabs button', '#why a[data-day]', '#whymore', '#qfilter button']) {
    for (const b of doc.querySelectorAll(sel)) { b.click(); await tick(); }
  }
  for (const svg of doc.querySelectorAll('svg')) {
    for (const x of [50, 400, 750]) svg.dispatchEvent(new w.MouseEvent('mousemove', { clientX: x, clientY: 100, bubbles: true }));
    svg.dispatchEvent(new w.MouseEvent('click', { clientX: 400, clientY: 100, bubbles: true }));
    await tick();
  }
  // with the key, a «send» button posts the issue itself; the API refuses it and its message is shown, then the
  // second press goes through and the button turns into «Надіслано ✓»
  if (key) {
    const fm = doc.querySelector('form.fx');
    fm.querySelector('input[type=radio]').checked = true;
    fm.dispatchEvent(new w.Event('input', { bubbles: true }));
    fm.querySelector('a.btn').click();
    await tick(50);
    errText = doc.querySelector('.senderr')?.textContent ?? '';
    fm.querySelector('a.btn').click();
    await tick(50);
    fm.querySelector('a.btn').click();
    await tick(50);
  }
  // without the key, a «send» button does not leave the page: it offers the key setup or GitHub this once (#1298); the
  // GitHub choice is remembered as sent (the test stops the navigation itself)
  if (!key) {
    w.addEventListener('click', (e) => e.preventDefault());
    const q = doc.querySelector('#qlist details.qc.q');
    q.open = true;
    q.querySelector('input[type=radio]').checked = true;
    q.dispatchEvent(new w.Event('input', { bubbles: true }));
    q.querySelector('a.btn[data-q]').click();
    await tick();
    doc.querySelector('[data-offer=key]').click();
    q.querySelector('a.btn[data-q]').click();
    await tick();
    q.querySelector('[data-offer=gh]').click();
    await tick(20);
  }
  const shape = {};
  for (const el of doc.querySelectorAll('*')) {
    const k = `${el.tagName}[${[...el.attributes].map((a) => a.name).sort().join(' ')}]`;
    shape[k] = (shape[k] ?? 0) + 1;
  }
  return { errors, sinks, calls, escHits, errText, shape, pwn: doc.querySelectorAll('[data-pwn]').length, text: doc.documentElement.textContent };
}

const count = (s, x) => s.split(x).length - 1;
const ALL_HITS = new Set(); // the esc() calls reached by the hostile render of any run

const RUNS = [{ key: false, hoursLater: 48, name: 'without the key, data two days old' }, { key: true, hoursLater: 0, name: 'with the owner key' },
  { key: true, hoursLater: 0, broken: true, name: 'with the key, GitHub failing and the scope count failed' }];
for (const { key, hoursLater, broken = false, name } of RUNS) {
  describe(`owner.html escapes every text it renders, ${name} (#1291)`, () => {
    let a, b;
    before(async () => { a = await render(PLAIN, { key, hoursLater, broken }); b = await render(HOSTILE, { key, hoursLater, broken }); for (const x of b.escHits) ALL_HITS.add(x); });
    it('PRC-02 (owner, 2026-12-06): the page renders without errors', () => {
      assert.deepEqual(a.errors, []);
      assert.deepEqual(b.errors, []);
    });
    it('PRC-02 (owner, 2026-12-06): hostile text adds no element and no attribute', () => {
      assert.equal(b.pwn, 0);
      assert.deepEqual(b.shape, a.shape);
    });
    it('PRC-02 (owner, 2026-12-06): the hostile text reaches the page as text, as often as the plain one', () => {
      assert.ok(count(a.text, PLAIN) > 150, `too little of state.json rendered: ${count(a.text, PLAIN)}`);
      assert.equal(count(b.text, HOSTILE), count(a.text, PLAIN));
    });
    it('PRC-02 (owner, 2026-12-06): the probe reaches the HTML sinks of the page', () => {
      const all = [...PAGE.matchAll(/\$\("(\w+)"\)\.innerHTML =/gu)].map((m) => m[1]);
      const missed = all.filter((id) => !b.sinks.has(id));
      // «who» is written only when GitHub refuses the key; «sent» only with the key; «stale» only for old data
      assert.deepEqual(missed, broken ? ['stale'] : key ? ['stale', 'who'] : ['sent', 'sent', 'sent', 'who']);
    });
    it('PRC-02 (owner, 2026-12-06): the probe reaches the other HTML sinks too, and a new one fails until it is listed here', () => {
      // every sink of the page that is not `$("id").innerHTML =`, with what the probe records when it is reached
      const OTHER = {
        'svg.innerHTML =': ['ssvg'], 'tip.innerHTML =': ['stip'], 'svgEl.innerHTML =': ['wsvg', 'psvg'], 'tp.innerHTML =': ['wtip', 'ptip'],
        '$("limform").insertAdjacentHTML(': ['insertAdjacentHTML:limform'],
        'el.insertAdjacentHTML(': [/^insertAdjacentHTML:/u], // a form or an item marked as answered (answers of the build or of the API)
        'wrap.insertAdjacentHTML(': key && !broken ? [/^insertAdjacentHTML:act/u] : [], // the send error: only with the key
        'a.outerHTML =': key && !broken ? ['outerHTML:btn'] : [], // a send that went through: only with the key
        'act.insertAdjacentHTML(': key ? [] : [/^insertAdjacentHTML:act/u], // the key-or-GitHub offer: only without the key
        'ko.insertAdjacentHTML(': key ? [] : ['insertAdjacentHTML:offer'], // the key setup inside that offer
      };
      const sites = [...PAGE.matchAll(/[\w$]+(?:\("\w+"\))?\.(?:innerHTML =|outerHTML =|insertAdjacentHTML\()/gu)].map((m) => m[0]).filter((x) => !/^\$\("\w+"\)\.innerHTML/u.test(x));
      assert.deepEqual([...new Set(sites)].sort(), Object.keys(OTHER).sort());
      const got = [...b.sinks];
      for (const [site, want] of Object.entries(OTHER)) for (const x of want) assert.ok(got.some((g) => (typeof x === 'string' ? g === x : x.test(g))), `${site} not reached: ${x}`);
    });
    if (key && !broken) it('PRC-02 (owner, 2026-12-06): with the key, the page talks only to api.github.com and a malformed repo never reaches a URL', () => {
      assert.ok(b.calls.includes('https://api.github.com/user'));
      assert.ok(b.calls.includes('https://api.github.com/repos/minakovval/Willowsum/issues'), 'no send was probed');
      assert.ok(b.errText.includes(`Validation Failed${HOSTILE}`), b.errText);
      assert.ok(b.text.includes('Надіслано ✓'), 'the second send went through');
      assert.ok(b.calls.length > 2);
      for (const u of b.calls) assert.ok(u === 'state.json' || u.startsWith('https://api.github.com/repos/minakovval/Willowsum/') || u === 'https://api.github.com/user', u);
    });
  });
}

describe('owner.html: the probe reaches every escaping site (#1295)', () => {
  it('PRC-02 (owner, 2026-12-06): every HTML write is in the form the sink lists above recognise', () => {
    // the sink lists match `x.innerHTML =`, `x.outerHTML =` and `x.insertAdjacentHTML(`. Any other mention of an HTML writer
    // (`innerHTML=`, `+=`, `??=`, `["innerHTML"] =`, `Object.assign(el, { innerHTML })`, `setHTMLUnsafe`, `document.write`, …)
    // would slip past them, so every mention fails unless it is one of those three spellings (an allow-list, not a deny-list)
    const WRITERS = /\b(?:innerHTML|outerHTML|insertAdjacentHTML|setHTMLUnsafe|parseHTMLUnsafe|createContextualFragment|srcdoc|DOMParser|document\.write(?:ln)?)\b/gu;
    // the receiver too must be the shape the sink lists read (`name.` or `$("id").`), not `a[0].`, `f(x).`, `a.b.` or `el .`
    const receiver = (at) => /(?:^|[^\w$.\])])[\w$]+(?:\("\w+"\))?$/u.test(PAGE.slice(Math.max(0, at - 80), at - 1));
    const canonical = (w, at) => PAGE[at - 1] === '.' && receiver(at) && (w === 'insertAdjacentHTML' ? PAGE[at + w.length] === '(' : /^(?:inner|outer)HTML$/u.test(w) && /^ =(?!=)/u.test(PAGE.slice(at + w.length)));
    const all = [...PAGE.matchAll(WRITERS)];
    const loose = all.filter((m) => !canonical(m[0], m.index)).map((m) => `owner.html:${PAGE.slice(0, m.index).split('\n').length}: ${m[0]}`);
    assert.deepEqual(loose, []);
    assert.ok(all.length > 40, `HTML writes found: ${all.length}`);
    // the sink lists check reach per site text, so a second site with the same text would ride on the first one's reach:
    // every site text occurs once, except those pinned here with their count
    const n = {};
    for (const m of PAGE.matchAll(/[\w$]+(?:\("\w+"\))?\.(?:innerHTML =|outerHTML =|insertAdjacentHTML\()/gu)) n[m[0]] = (n[m[0]] ?? 0) + 1;
    assert.deepEqual(Object.entries(n).filter(([, c]) => c > 1), [['$("sent").innerHTML =', 3]]);
  });
  it('PRC-02 (owner, 2026-12-06): every esc() call of the page runs in at least one of the runs above', () => {
    assert.ok(ESC_SITES.length > 140, `esc() calls found: ${ESC_SITES.length}`);
    const missed = ESC_SITES.map((line, i) => [i, line]).filter(([i]) => !ALL_HITS.has(i)).map(([, line]) => `owner.html:${line}`);
    assert.deepEqual(missed, [], 'extend the fixture or a run so these esc() calls are reached');
  });
});

// #1298: the owner answered Q-034 on GitHub, the issue lost its label, and the question still looked unanswered; the
// page also sent the owner to GitHub, which the owner does not want. These runs check what the owner sees.
async function page({ answers = [], sentLocal = null, key = false, issues = [], storage = 'ok', route = 'q', post = null, check = () => ({ ok: true, json: async () => [] }), edit = (x) => x } = {}) {
  const calls = [], errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => { if (!/Not implemented: Window's scrollTo/u.test(e.message)) errors.push(e.message); });
  const dom = new JSDOM(PAGE, { runScripts: 'dangerously', pretendToBeVisual: true, url: `https://owner.example/#${route}`, virtualConsole: vc,
    beforeParse(w) {
      w.setInterval = () => 0; // the live refresh (owner-views.dom.mjs tests it) would keep the process alive and redraw mid-probe
      if (key) w.localStorage.setItem('willowsum-dash-token', 'github_pat_probe');
      if (sentLocal) w.localStorage.setItem('willowsum-dash-sent', JSON.stringify(sentLocal));
      // a browser that refuses storage (private mode, blocked site data): writes, or reads too, throw
      const blocked = () => { throw new w.DOMException('The operation is insecure.', 'SecurityError'); };
      if (storage !== 'ok') w.Storage.prototype.setItem = blocked;
      if (storage === 'blocked') w.Storage.prototype.getItem = blocked;
      const NOW = Date.parse(STATE.asOf), RealDate = w.Date;
      w.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [NOW])); } static now() { return NOW; } };
      w.Element.prototype.scrollIntoView = () => {};
      w.fetch = async (url, opt = {}) => {
        calls.push(url);
        if (post && opt.method === 'POST') return post();
        if (url === 'state.json') return { ok: true, json: async () => edit({ ...structuredClone(STATE), answers }) };
        if (url === 'https://api.github.com/user') return { ok: true, json: async () => ({ login: 'minakovval' }) };
        if (url.includes('/issues?creator=')) return { ok: true, json: async () => issues };
        if (url.endsWith('/issues?per_page=1')) return check(); // the key check on «Зберегти»
        throw new Error(`unexpected fetch ${url}`);
      };
    } });
  await tick(200);
  return { w: dom.window, doc: dom.window.document, calls, errors };
}
const Q = STATE.questions[0].id, Q2 = STATE.questions[1].id;
// shown: in the page and no ancestor hidden (the dashboard, with its own key setup, is hidden on the questions page)
const shown = (el) => { for (let x = el; x; x = x.parentElement) if (x.hidden) return false; return !!el?.isConnected; };
const card = (doc, id) => doc.querySelector(`#qlist details.qc.q[id="${id}"]`);
const status = (doc, id) => card(doc, id).querySelector('.sent-st')?.textContent ?? '';
const answer = (n, keys, created = '2026-12-05T20:00:00Z') => ({ n, title: `Відповідь ${n}`, state: 'open', created, closed: null, comments: 0, keys });

describe('owner.html: an answer the owner sent shows as sent and stops asking (#1298)', () => {
  it('PRC-02 (owner, 2026-12-06): a question answered in the build is marked on its card and leaves «5 хвилин»', async () => {
    const { doc, errors } = await page({ answers: [answer(1298, [`q:${Q}`])] });
    assert.deepEqual(errors, []);
    assert.ok(card(doc, Q).classList.contains('answered'));
    assert.match(status(doc, Q), /Надіслано .* · ведучий ще не обробив · #1298/u);
    assert.ok(card(doc, Q).querySelector('.act').classList.contains('done'));
    assert.ok(!card(doc, Q2).classList.contains('answered'));
    assert.doesNotMatch(doc.getElementById('quick').textContent, new RegExp(`${Q}:`, 'u'));
  });
  it('PRC-02 (owner, 2026-12-06): without the key a send stays on the page and offers the key setup; GitHub only on request, then «чекає обробки»', async () => {
    const { w, doc, errors } = await page();
    let left = 0;
    w.addEventListener('click', (e) => { if (!e.defaultPrevented && e.target.closest('a[href^="https://github.com/"]')) left++; e.preventDefault(); });
    const c = card(doc, Q);
    c.open = true;
    c.querySelector('input[type=radio]').checked = true;
    c.dispatchEvent(new w.Event('input', { bubbles: true }));
    c.querySelector('a.btn[data-q]').click();
    await tick();
    assert.equal(left, 0, 'the send button left the page');
    assert.ok(c.querySelector('.offer [data-offer=key]'));
    c.querySelector('[data-offer=key]').click();
    assert.ok(shown(c.querySelector('.offer .tokin')), 'the key setup opens in the card');
    c.querySelector('[data-offer=gh]').click();
    await tick(20);
    assert.equal(left, 1, 'GitHub opens once, on request');
    assert.equal(c.querySelector('.offer'), null);
    const saved = JSON.parse(w.localStorage.getItem('willowsum-dash-sent'));
    assert.deepEqual(saved.map((x) => x.keys), [[`q:${Q}`]]);
    assert.ok(c.classList.contains('answered'));
    assert.match(status(doc, Q), /чекає обробки/u);
    assert.equal(c.querySelector('.sent-st a'), null, 'no issue number yet');
    // the type filter re-renders the cards; the mark stays
    for (const b of doc.querySelectorAll('#qfilter button')) { b.click(); await tick(20); }
    assert.match(status(doc, Q), /чекає обробки/u);
    assert.deepEqual(errors, []);
  });
  it('PRC-02 (owner, 2026-12-06): «Відповісти ще раз» unmarks the card and forgets this browser\'s send', async () => {
    const { w, doc } = await page({ sentLocal: [{ at: '2026-12-05T21:00:00Z', keys: [`q:${Q}`] }, { at: '2026-12-05T21:00:00Z', keys: [`q:${Q2}`] }] });
    assert.match(status(doc, Q), /чекає обробки/u);
    card(doc, Q).querySelector('.again').click();
    assert.ok(!card(doc, Q).classList.contains('answered'));
    assert.ok(!card(doc, Q).querySelector('.act').classList.contains('done'));
    assert.deepEqual(JSON.parse(w.localStorage.getItem('willowsum-dash-sent')).map((x) => x.keys), [[`q:${Q2}`]]);
  });
  it('PRC-02 (owner, 2026-12-06): the build\'s answer replaces this browser\'s note; an old or malformed note is ignored', async () => {
    const { doc, errors } = await page({ answers: [answer(1300, [`q:${Q}`], '2026-12-05T21:01:00Z')],
      sentLocal: [{ at: '2026-12-05T21:00:00Z', keys: [`q:${Q}`] }, { at: '2026-11-01T00:00:00Z', keys: [`q:${Q2}`] }, { at: 5, keys: 'x' }, null] });
    assert.deepEqual(errors, []);
    assert.match(status(doc, Q), /#1300/u);
    assert.doesNotMatch(status(doc, Q), /чекає обробки/u);
    assert.ok(!card(doc, Q2).classList.contains('answered'), 'a note older than 14 days');
  });
  it('PRC-02 (owner, 2026-12-06): a broken note in the browser does not break the page', async () => {
    const { w, doc, errors } = await page();
    w.localStorage.setItem('willowsum-dash-sent', '{not json');
    w.markAnswers();
    assert.deepEqual(errors, []);
    assert.ok(!card(doc, Q).classList.contains('answered'));
  });
  it('PRC-02 (owner, 2026-12-06): with the key the page reads the owner\'s own issues by author, so an unlabelled answer counts', async () => {
    const { doc, calls, errors } = await page({ key: true, issues: [
      { number: 1298, title: 'Відповідь', state: 'open', created_at: '2026-12-05T20:00:00Z', closed_at: null, comments: 1, labels: [], body: `<!-- owner-key: q:${Q} -->` },
      { number: 7, title: 'PR', state: 'open', created_at: '2026-12-05T20:00:00Z', closed_at: null, comments: 0, pull_request: {}, body: `<!-- owner-key: q:${Q2} -->` }] });
    assert.deepEqual(errors, []);
    const [owner] = STATE.repo.split('/');
    assert.ok(calls.includes(`https://api.github.com/repos/${STATE.repo}/issues?creator=${owner}&state=all&since=2026-10-06T21:10:01.000Z&per_page=100`), calls.join('\n'));
    assert.ok(!calls.some((u) => /labels=/u.test(u)));
    assert.match(status(doc, Q), /ведучий відповів — 1 коментар · #1298/u);
    assert.ok(!card(doc, Q2).classList.contains('answered'), 'a pull request is not an answer');
  });
  it('PRC-02 (owner, 2026-12-06): with the key, «Надіслано, ведучий ще не обробив» lists only the owner\'s answers, not their other issues', async () => {
    const { doc, errors } = await page({ key: true, issues: [
      { number: 1298, title: 'Відповідь Q', state: 'open', created_at: '2026-12-05T20:00:00Z', closed_at: null, comments: 0, body: `<!-- owner-key: q:${Q} -->` },
      { number: 1301, title: 'Інша задача власника', state: 'open', created_at: '2026-12-05T20:00:00Z', closed_at: null, comments: 0, body: 'без маркера' }] });
    assert.deepEqual(errors, []);
    const sent = doc.getElementById('sent').textContent;
    assert.match(sent, /Відповідь Q/u);
    assert.doesNotMatch(sent, /Інша задача власника/u);
    // folded by default, with the count in the title (owner, 2026-12-10)
    const d = doc.querySelector('#sent > details');
    assert.equal(d.open, false);
    assert.equal(d.querySelector('summary').textContent, 'Надіслано, ведучий ще не обробив · 1');
  });
  it('PRC-02 (owner, 2026-12-06): where the browser refuses to save, a send to GitHub still works and the page shows no error', async () => {
    const { w, doc, errors } = await page({ storage: 'readonly' });
    let left = 0;
    w.addEventListener('click', (e) => { if (!e.defaultPrevented && e.target.closest('a[href^="https://github.com/"]')) left++; e.preventDefault(); });
    const c = card(doc, Q);
    c.open = true;
    c.querySelector('a.btn[data-q]').click();
    await tick();
    c.querySelector('[data-offer=gh]').click();
    await tick(20);
    assert.equal(left, 1);
    assert.ok(!c.classList.contains('answered'), 'nothing could be noted');
    assert.deepEqual(errors, []);
  });
  it('PRC-02 (owner, 2026-12-06): where the browser refuses storage altogether, the send still offers the key setup instead of leaving', async () => {
    const { w, doc, errors } = await page({ storage: 'blocked' });
    let left = 0;
    w.addEventListener('click', (e) => { if (!e.defaultPrevented && e.target.closest('a[href^="https://github.com/"]')) left++; e.preventDefault(); });
    const c = card(doc, Q);
    c.open = true;
    c.querySelector('a.btn[data-q]').click();
    await tick();
    assert.equal(left, 0);
    assert.ok(c.querySelector('.offer [data-offer=key]'));
    assert.deepEqual(errors, []);
  });
  for (const route of ['q', 'Q']) it(`PRC-02 (owner, 2026-12-06): on the questions page (#${route === 'q' ? 'q' : 'Q-NNN'}), «Налаштувати» shows the key setup in the card and saving the key works there`, async () => {
    const { w, doc, calls, errors } = await page({ route: route === 'q' ? 'q' : Q });
    w.addEventListener('click', (e) => e.preventDefault());
    assert.ok(doc.getElementById('main').hidden, 'the dashboard is hidden here');
    const c = card(doc, Q);
    c.open = true;
    c.querySelector('a.btn[data-q]').click();
    await tick();
    c.querySelector('[data-offer=key]').click();
    const input = c.querySelector('.offer .tokin');
    assert.ok(shown(input), 'the key field is visible on the questions page');
    assert.equal(doc.activeElement, input);
    c.querySelector('[data-offer=key]').click();
    assert.equal(c.querySelectorAll('.tokin').length, 1, 'a second tap does not add a second form');
    input.value = ' github_pat_new ';
    c.querySelector('.offer .tokset').click();
    await tick(50);
    assert.ok(calls.some((u) => u.endsWith('/issues?per_page=1')), 'the key is checked');
    assert.equal(w.localStorage.getItem('willowsum-dash-token'), 'github_pat_new');
    assert.ok(doc.body.classList.contains('tok'));
    assert.match(c.querySelector('.offer').textContent, /Ключ збережено/u);
    assert.equal(c.querySelector('.tokin'), null, 'the key is not left in the card');
    assert.deepEqual(errors, []);
  });
  for (const refused of [401, 403, 404]) it(`PRC-02 (owner, 2026-12-06): a key GitHub refuses (${refused}) offers «Замінити ключ» in the card, and the new key replaces it`, async () => {
    let status = refused;
    const { w, doc, errors } = await page({ key: true, post: () => (status === refused
      ? { ok: false, status, json: async () => ({ message: 'Resource not accessible by personal access token' }) }
      : { ok: true, json: async () => ({ number: 7 }) }) });
    const c = card(doc, Q);
    c.open = true;
    c.querySelector('input[type=radio]').checked = true;
    c.dispatchEvent(new w.Event('input', { bubbles: true }));
    c.querySelector('a.btn[data-q]').click();
    await tick(50);
    assert.match(c.querySelector('.offer .senderr').textContent, refused === 401 ? /не підходить або закінчився/u : /немає доступу до issue/u);
    assert.match(c.querySelector('.offer').textContent, /Fine-grained tokens → ключ → Edit/u, 'says where the key\'s access is changed');
    c.querySelector('.offer [data-offer=key]').click();
    const input = c.querySelector('.offer .tokin');
    assert.ok(shown(input));
    input.value = 'github_pat_right';
    c.querySelector('.offer .tokset').click();
    await tick(50);
    assert.equal(w.localStorage.getItem('willowsum-dash-token'), 'github_pat_right');
    status = 201;
    c.querySelector('a.btn[data-q]').click();
    await tick(50);
    assert.equal(c.querySelector('.offer'), null, 'a new send clears the old offer');
    assert.equal(c.querySelector('.senderr'), null);
    assert.deepEqual(errors, []);
  });  it('PRC-02 (owner, 2026-12-06): another refusal (500) shows the error without «Замінити ключ»', async () => {
    const { w, doc, errors } = await page({ key: true, post: () => ({ ok: false, status: 500, json: async () => ({ message: 'Server Error' }) }) });
    const c = card(doc, Q);
    c.open = true;
    c.querySelector('input[type=radio]').checked = true;
    c.dispatchEvent(new w.Event('input', { bubbles: true }));
    c.querySelector('a.btn[data-q]').click();
    await tick(50);
    assert.match(c.querySelector('.senderr').textContent, /500 Server Error/u);
    assert.equal(c.querySelector('[data-offer=key]'), null);
    assert.deepEqual(errors, []);
  });
  it('PRC-02 (owner, 2026-12-06): a replacement GitHub refuses keeps the old key, so the next send still goes from the page', async () => {
    let posts = 0;
    const { w, doc, errors } = await page({ key: true, post: () => (posts++ ? { ok: true, json: async () => ({ number: 8 }) } : { ok: false, status: 403, json: async () => ({}) }),
      check: () => ({ ok: false, status: 401, json: async () => ({}) }) });
    const c = card(doc, Q);
    c.open = true;
    c.querySelector('input[type=radio]').checked = true;
    c.dispatchEvent(new w.Event('input', { bubbles: true }));
    c.querySelector('a.btn[data-q]').click();
    await tick(50);
    c.querySelector('.offer [data-offer=key]').click();
    c.querySelector('.offer .tokin').value = 'github_pat_wrong';
    c.querySelector('.offer .tokset').click();
    await tick(50);
    assert.match(c.querySelector('.tokerr').textContent, /не підходить/u);
    assert.equal(w.localStorage.getItem('willowsum-dash-token'), 'github_pat_probe');
    c.querySelector('a.btn[data-q]').click();
    await tick(50);
    assert.equal(posts, 2, 'the second send posts with the old key instead of offering the setup');
    assert.deepEqual(errors, []);
  });
  it('PRC-02 (owner, 2026-12-06): a replacement GitHub refuses is not used: the next send goes with the old key', async () => {
    let posts = 0;
    const { w, doc, errors } = await page({ key: true, post: () => (posts++ ? { ok: true, json: async () => ({ number: 9 }) } : { ok: false, status: 403, json: async () => ({}) }),
      check: () => ({ ok: false, status: 401, json: async () => ({}) }) });
    const auth = [], f = w.fetch;
    w.fetch = (url, opt = {}) => { if (opt.method === 'POST') auth.push(opt.headers.Authorization); return f(url, opt); };
    const c = card(doc, Q);
    c.open = true;
    c.querySelector('input[type=radio]').checked = true;
    c.dispatchEvent(new w.Event('input', { bubbles: true }));
    c.querySelector('a.btn[data-q]').click();
    await tick(50);
    c.querySelector('.offer [data-offer=key]').click();
    c.querySelector('.offer .tokin').value = 'github_pat_refused';
    c.querySelector('.offer .tokset').click();
    await tick(50);
    c.querySelector('a.btn[data-q]').click();
    await tick(50);
    assert.deepEqual(auth, ['Bearer github_pat_probe', 'Bearer github_pat_probe'], 'the refused key never goes out with a send');
    assert.deepEqual(errors, []);
  });
  it('PRC-02 (owner, 2026-12-06): with the setup open in two cards, «Зберегти» stores the key of its own form; a click in a field stores nothing', async () => {
    const { w, doc, errors } = await page();
    w.addEventListener('click', (e) => e.preventDefault());
    const cs = [card(doc, Q), card(doc, Q2)];
    for (const c of cs) {
      c.open = true;
      c.querySelector('input[type=radio]').checked = true;
      c.dispatchEvent(new w.Event('input', { bubbles: true }));
      c.querySelector('a.btn[data-q]').click();
      await tick();
      c.querySelector('[data-offer=key]').click();
    }
    cs[0].querySelector('.tokin').value = 'github_pat_one';
    cs[1].querySelector('.tokin').value = 'github_pat_two';
    cs[0].querySelector('.tokin').click();
    await tick(20);
    assert.equal(w.localStorage.getItem('willowsum-dash-token'), null);
    cs[1].querySelector('.tokset').click();
    await tick(50);
    assert.equal(w.localStorage.getItem('willowsum-dash-token'), 'github_pat_two');
    assert.deepEqual(errors, []);
  });
  it('PRC-02 (owner, 2026-12-06): a key GitHub refuses on «Зберегти» is neither stored nor shown back', async () => {
    const { w, doc, errors } = await page({ check: () => ({ ok: false, status: 401, json: async () => ({}) }) });
    w.addEventListener('click', (e) => e.preventDefault());
    const c = card(doc, Q);
    c.open = true;
    c.querySelector('input[type=radio]').checked = true;
    c.dispatchEvent(new w.Event('input', { bubbles: true }));
    c.querySelector('a.btn[data-q]').click();
    await tick();
    c.querySelector('[data-offer=key]').click();
    c.querySelector('.offer .tokin').value = 'github_pat_secret_refused';
    c.querySelector('.offer .tokset').click();
    await tick(50);
    assert.equal(w.localStorage.getItem('willowsum-dash-token'), null);
    assert.ok(!doc.body.classList.contains('tok'));
    assert.match(c.querySelector('.tokerr').textContent, /не підходить/u);
    assert.ok(!doc.body.innerHTML.includes('github_pat_secret_refused'), 'the key is not echoed in the page');
    assert.deepEqual(errors, []);
  });
  it('PRC-02 (owner, 2026-12-06): an element drawn from state.json with the id «tokoff» or the class «tokset» does not act as a key control', async () => {
    const { w, doc, errors } = await page({ key: true, edit: (s) => { s.questions[0].id = 'tokoff'; return s; } });
    w.addEventListener('click', (e) => e.preventDefault());
    const c = doc.querySelector('#qlist [id="tokoff"]');
    assert.ok(c, 'the hostile card is drawn');
    c.click();
    c.querySelector('summary')?.click();
    await tick(20);
    assert.equal(w.localStorage.getItem('willowsum-dash-token'), 'github_pat_probe', 'the key stays');
    // the worst case: a form-like group outside the page's own setup (#sendcfg, a card's offer)
    const ol = doc.createElement('ol'), inp = doc.createElement('input'), fake = doc.createElement('button');
    inp.className = 'tokin'; inp.value = 'github_pat_planted'; fake.className = 'tokset';
    ol.append(inp, fake); doc.getElementById('qlist').append(ol);
    fake.click();
    await tick(20);
    assert.equal(w.localStorage.getItem('willowsum-dash-token'), 'github_pat_probe');
    assert.deepEqual(errors, []);
  });
  it('PRC-02 (owner, 2026-12-06): without the key the card hint tells how to set it up there, not «внизу секції»', async () => {
    const { doc } = await page();
    const h = card(doc, Q).querySelector('.h-gh').textContent;
    assert.doesNotMatch(h, /внизу секції/u);
    assert.match(h, /налаштуйте ключ: кнопка «Надіслати відповідь» покаже як/u);
  });
});

// The owner, 2026-12-10: «у переліку питань безліч питань, на які вже надані відповіді». An answered question waits for the
// lead to move the answer into the register; until then it is kept apart in a closed block, and the counts leave it out.
describe('owner.html: answered questions leave the open list until the lead takes them (owner, 2026-12-10)', () => {
  const sentBox = (doc) => doc.querySelector('#qlist details.sentq');
  it('PRC-02: a question answered in the build moves into the closed «Надіслано, чекає обробки» block, the rest stay open', async () => {
    const { doc, errors } = await page({ answers: [answer(1298, [`q:${Q}`])] });
    assert.deepEqual(errors, []);
    const box = sentBox(doc);
    assert.ok(box && !box.open, 'the block starts closed');
    assert.match(box.querySelector('summary').textContent, /^Надіслано, чекає обробки ведучим · 1$/u);
    assert.ok(box.contains(card(doc, Q)), 'the answered card is inside the block');
    assert.ok(!box.contains(card(doc, Q2)) && card(doc, Q2), 'an unanswered card stays in the open list');
    assert.match(status(doc, Q), /Надіслано .* · ведучий ще не обробив · #1298/u, 'the card still says what happened to the answer');
    const n = STATE.questions.length;
    assert.equal(doc.getElementById('qcount').textContent, `${n - 1} чекають відповіді · 1 надіслано`);
    assert.match(doc.querySelector('#qfilter button[data-k=all]').textContent, new RegExp(`· ${n - 1}$`, 'u'));
    const tile = doc.querySelector('#qtiles .tile');
    assert.equal(tile.querySelector('b').textContent, String(n - 1));
    assert.match(tile.querySelector('small').textContent, /ще 1 надіслано/u);
    assert.doesNotMatch(doc.getElementById('qtop').textContent, new RegExp(`${Q}\\b`, 'u'), 'not among the blocking ones to answer first');
  });
  it('PRC-02: nothing answered — no block, every question in the open list', async () => {
    const { doc, errors } = await page();
    assert.deepEqual(errors, []);
    assert.equal(sentBox(doc), null);
    assert.equal(doc.getElementById('qcount').textContent, `${STATE.questions.length} чекають відповіді`);
  });
  it('PRC-02: everything answered — the open list says so', async () => {
    const { doc, errors } = await page({ answers: [answer(1298, STATE.questions.map((q) => `q:${q.id}`))] });
    assert.deepEqual(errors, []);
    assert.match(doc.getElementById('qlist').firstElementChild.textContent, /Питань, що чекають вашої відповіді, немає/u);
    assert.equal(sentBox(doc).querySelectorAll('details.qc.q').length, STATE.questions.length);
  });
  it('PRC-02: a link to an answered question opens the block and the card', async () => {
    const { doc, errors } = await page({ answers: [answer(1298, [`q:${Q}`])], route: Q });
    assert.deepEqual(errors, []);
    assert.ok(sentBox(doc).open);
    assert.ok(card(doc, Q).open);
  });
  it('PRC-02: the per-type filter and tile count only the waiting questions of that type', async () => {
    const typed = (st) => ({ ...st, questions: st.questions.map((q, i) => ({ ...q, type: i < 2 ? 'Р' : 'В' })) });
    const { doc, errors } = await page({ answers: [answer(1298, [`q:${Q}`])], edit: typed });
    assert.deepEqual(errors, []);
    assert.match(doc.querySelector('#qfilter button[data-k=Р]').textContent, /· 1$/u);
    assert.equal(doc.querySelector('#qtiles a[href="#q:Р"] b').textContent, '1');
    assert.equal(doc.querySelector('#qtiles a[href="#q:В"] b').textContent, '1');
  });
  it('PRC-02: the release chips (the forecast is in the same rows since 2026-12-10) and «Блокують» of the current release leave an answered question out', async () => {
    const rel = STATE.questions[0].release, n = STATE.questions.filter((q) => q.release === rel && q.blocking).length;
    const { doc, errors } = await page({ answers: [answer(1298, [`q:${Q}`])], route: '' });
    assert.deepEqual(errors, []);
    assert.match(doc.getElementById('rel').textContent, new RegExp(`${n - 1} пит\\.`, 'u'));
    assert.doesNotMatch(doc.getElementById('rel').textContent, new RegExp(`${n} пит\\.`, 'u'));
    const cur = doc.getElementById('cur').textContent;
    assert.match(cur, /Блокують/u);
    assert.doesNotMatch(cur, new RegExp(`${Q}\\b`, 'u'));
    assert.match(cur, new RegExp(`${Q2}\\b`, 'u'));
  });
  it('PRC-02: the live list read with the key updates the counts at once and leaves the cards where they are', async () => {
    const { doc, errors } = await page({ key: true, issues: [
      { number: 1381, title: 'Відповідь Q', state: 'open', created_at: '2026-12-05T20:00:00Z', closed_at: null, comments: 0, body: `<!-- owner-key: q:${Q} -->` }] });
    assert.deepEqual(errors, []);
    assert.equal(doc.getElementById('qcount').textContent, `${STATE.questions.length - 1} чекають відповіді · 1 надіслано`);
    assert.ok(card(doc, Q).classList.contains('answered'));
  });
});

describe('owner.html: «Свій варіант», «Потрібне уточнення» and the focus list follow the answers (owner, 2026-12-10)', () => {
  const pick = (w, c, v, text = '') => {
    c.querySelector(`input[type=radio][value="${v}"]`).checked = true;
    c.querySelector('textarea').value = text;
    c.querySelector('textarea').dispatchEvent(new w.Event('input', { bubbles: true }));
    const a = c.querySelector('a.btn[data-q], .act .btn');
    const u = a.getAttribute('href') ? new URL(a.href).searchParams : null;
    return { a, off: a.getAttribute('aria-disabled') === 'true', title: u?.get('title') ?? '', body: u?.get('body') ?? '' };
  };
  it('PRC-02: «Свій варіант» needs a comment and is sent as the answer «own»', async () => {
    const { w, doc, errors } = await page();
    const c = card(doc, Q);
    assert.deepEqual([...c.querySelectorAll('label.opt.alt .ot')].map((x) => x.textContent), ['Свій варіант', 'Потрібне уточнення']);
    assert.ok(pick(w, c, 'own').off, 'no comment, no send');
    assert.match(doc.getElementById(`l-${Q}`).textContent, /обов'язково/u);
    const s = pick(w, c, 'own', 'лише раз на тиждень');
    assert.ok(!s.off);
    assert.match(s.title, new RegExp(`^Відповідь ${Q}: свій варіант — `, 'u'));
    assert.ok(s.body.includes(`<!-- owner-key: q:${Q} -->`) && s.body.includes(`<!-- owner-answer ${Q} own -->`), s.body);
    assert.match(s.body, /\*\*Відповідь:\*\* свій варіант \(у коментарі\)\n\n\*\*Коментар:\*\* лише раз на тиждень/u);
    assert.doesNotMatch(pick(w, c, STATE.questions[0].options[0].k).title, /свій варіант/u, 'an option of the register is sent as before');
    assert.deepEqual(errors, []);
  });
  it('PRC-02: a question without options offers only «Потрібне уточнення» (free text is already the own answer)', async () => {
    const { doc } = await page();
    const none = STATE.questions.find((q) => !q.options.length).id;
    assert.deepEqual([...card(doc, none).querySelectorAll('label.opt.alt input')].map((x) => x.value), ['ask']);
  });
  it('PRC-02: «Потрібне уточнення» needs a comment and goes under its own key, so the question keeps waiting', async () => {
    const { w, doc } = await page();
    const c = card(doc, Q);
    assert.ok(pick(w, c, 'ask').off);
    const s = pick(w, c, 'ask', 'що таке «рахунок»?');
    assert.match(s.title, new RegExp(`^Уточнення ${Q} — `, 'u'));
    assert.ok(s.body.includes(`<!-- owner-key: ask:q:${Q} -->`), s.body);
    assert.ok(!s.body.includes(`owner-key: q:${Q}`) && !s.body.includes('owner-answer'), s.body);
    assert.match(s.body, /\*\*Потрібне уточнення:\*\* що таке «рахунок»\?/u);
  });
  it('PRC-02: a clarification sent shows on its card, and the question stays in the open list and the counts', async () => {
    const { doc, errors } = await page({ answers: [answer(1400, [`ask:q:${Q}`])] });
    assert.deepEqual(errors, []);
    const c = card(doc, Q), st = c.querySelector('.askst');
    assert.ok(!c.classList.contains('answered') && !c.closest('details.sentq'));
    assert.ok(!st.hidden);
    assert.match(st.textContent, /^Уточнення надіслано .+ · ведучий ще не обробив · #1400$/u);
    assert.equal(doc.getElementById('qcount').textContent, `${STATE.questions.length} чекають відповіді`);
    assert.ok(card(doc, Q2).querySelector('.askst').hidden, 'no line on the other cards');
  });
  it('PRC-02: with the key a clarification is posted and the form stays open for the answer', async () => {
    const { w, doc, errors } = await page({ key: true, post: () => ({ ok: true, json: async () => ({ number: 1401 }) }) });
    const c = card(doc, Q);
    pick(w, c, 'ask', 'поясніть').a.click();
    await tick(50);
    assert.deepEqual(errors, []);
    assert.equal(c.querySelector('textarea').value, '');
    assert.ok(!c.querySelector('textarea').disabled && c.querySelector('a.btn[data-q]'), 'the form is not closed');
    assert.ok(!c.classList.contains('answered'));
    assert.match(c.querySelector('.askst').textContent, /^Уточнення надіслано/u);
  });
  it('PRC-02: a wave question offers the same two, with the comment required', async () => {
    const { w, doc } = await page({ route: '' });
    const f = doc.querySelector('form.fx[data-f=wave]:not([hidden])');
    assert.ok(pick(w, f, 'own').off);
    const own = pick(w, f, 'own', 'інакше');
    assert.ok(own.body.includes(`<!-- owner-answer ${f.dataset.file} ${f.dataset.n} own -->`), own.body);
    const ask = pick(w, f, 'ask', 'незрозуміло');
    assert.ok(ask.body.includes(`<!-- owner-key: ask:wave:${f.dataset.file}:${f.dataset.n} -->`), ask.body);
  });
  it('PRC-02: «блокуючі питання найближчих релізів» hide the answered ones and count the rest', async () => {
    const qs = STATE.focus.find((f) => f.kind === 'qs');
    const { doc, errors } = await page({ route: '', answers: [answer(1298, [`q:${qs.qs[0]}`])] });
    assert.deepEqual(errors, []);
    const ul = doc.querySelector('ul[data-qs]');
    assert.ok(ul.querySelector(`li[data-q="${qs.qs[0]}"]`).hidden);
    assert.ok(!ul.querySelector(`li[data-q="${qs.qs[1]}"]`).hidden);
    assert.match(ul.closest('details').querySelector('summary b').textContent, new RegExp(`^${qs.qs.length - 1} `, 'u'));
    assert.ok(ul.nextElementSibling.hidden);
    const all = await page({ route: '', answers: [answer(1298, qs.qs.map((id) => `q:${id}`))] });
    const ul2 = all.doc.querySelector('ul[data-qs]');
    assert.ok(!ul2.nextElementSibling.hidden);
    assert.match(ul2.closest('details').querySelector('summary b').textContent, /на всі ви відповіли/u);
  });
  it('PRC-02: the live list read with the key updates «5 хвилин» and the focus list at once', async () => {
    const before = await page({ route: '' });
    const top = before.doc.getElementById('quick').textContent.match(/(Q-\d+):/u)[1];
    const { doc, errors } = await page({ route: '', key: true, issues: [
      { number: 1381, title: 'Відповідь', state: 'open', created_at: '2026-12-05T20:00:00Z', closed_at: null, comments: 0, body: `<!-- owner-key: q:${top} -->` }] });
    assert.deepEqual(errors, []);
    assert.doesNotMatch(doc.getElementById('quick').textContent, new RegExp(`${top}:`, 'u'));
    assert.ok(doc.querySelector(`ul[data-qs] li[data-q="${top}"]`).hidden);
  });
});
