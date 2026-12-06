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

const HOSTILE = '<i data-pwn>" data-pwn="&amp;', PLAIN = 'z'.repeat(HOSTILE.length);
// Not suffixed: dates (the page parses them), numbers in text, the enumerations the page looks up in its own tables,
// and `repo`, which the page checks for the owner/name shape (the run with the key breaks it on purpose).
// `why` is an enumeration only in a stuck PR (owner, lead, ci, idle); a day's `why` is free text and is suffixed (sec review #1294).
const DATE = /^\d{4}-\d\d-\d\d/u, NUM = /^[\d\s.,%+−–-]*$/u, ENUM = new Set(['kind', 'status', 'cat', 'repo']), WHY = new Set(['owner', 'lead', 'ci', 'idle']);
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
  const issue = (n, state) => ({ number: n, title: `Відповідь ${n}${sfx}`, state, created_at: '2026-12-05T10:00:00Z', closed_at: null, comments: 0, body: `<!-- owner-key: q:Q-0${n} -->` });
  const dom = new JSDOM(PAGE_RUN, { runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://owner.example/', virtualConsole: vc,
    beforeParse(w) {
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
        if (/^https:\/\/api\.github\.com\/repos\/[\w.-]+\/[\w.-]+\/issues\?labels=owner-answer/u.test(url)) return { ok: true, json: async () => [issue(1, 'open'), issue(2, 'closed')] };
        // the first send is refused with a hostile message, the second one goes through
        if (opt.method === 'POST') return posts++ ? { ok: true, json: async () => ({ number: 3 }) } : { ok: false, status: 422, json: async () => ({ message: `Validation Failed${sfx}` }) };
        throw new Error(`unexpected fetch ${url}`);
      };
    } });
  const w = dom.window, doc = w.document;
  await tick(200);
  // the interactions that write HTML: the chart's tabs and hover, a day of the chart, the folds, the question filter
  for (const sel of ['#gtabs button', '#stabs button', '#why a[data-day]', '#fcmore', '#whymore', '#qfilter button']) {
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
    const canonical = (w, at) => PAGE[at - 1] === '.' && (w === 'insertAdjacentHTML' ? PAGE[at + w.length] === '(' : /^(?:inner|outer)HTML$/u.test(w) && /^ =(?!=)/u.test(PAGE.slice(at + w.length)));
    const all = [...PAGE.matchAll(WRITERS)];
    const loose = all.filter((m) => !canonical(m[0], m.index)).map((m) => `owner.html:${PAGE.slice(0, m.index).split('\n').length}: ${m[0]}`);
    assert.deepEqual(loose, []);
    assert.ok(all.length > 40, `HTML writes found: ${all.length}`);
  });
  it('PRC-02 (owner, 2026-12-06): every esc() call of the page runs in at least one of the runs above', () => {
    assert.ok(ESC_SITES.length > 140, `esc() calls found: ${ESC_SITES.length}`);
    const missed = ESC_SITES.map((line, i) => [i, line]).filter(([i]) => !ALL_HITS.has(i)).map(([, line]) => `owner.html:${line}`);
    assert.deepEqual(missed, [], 'extend the fixture or a run so these esc() calls are reached');
  });
});
