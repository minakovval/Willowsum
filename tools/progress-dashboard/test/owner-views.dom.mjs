// What the owner's page shows (PRC-02, owner 2026-12-07; review of #1310): the «Що змінилося» periods and the stored
// choice, the scope table in SP, the PoC row of the forecast chart. The page renders the probe fixture in jsdom with
// a fixed clock. jsdom is a dev dependency of the root, so this file is not a *.test.mjs: owner-escape.dom.mjs imports
// it, and the `web` job runs both after `pnpm install` (node --test tools/progress-dashboard/test/owner-escape.dom.mjs).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';

const HERE = dirname(fileURLToPath(import.meta.url));
const PAGE = readFileSync(join(HERE, '..', 'owner.html'), 'utf8');
const BASE = JSON.parse(readFileSync(join(HERE, 'fixtures', 'state-probe.json'), 'utf8'));
const NOW = Date.parse(BASE.asOf), H = 36e5, DAY = 24 * H;
const iso = (ms) => new Date(ms).toISOString();
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

// one merged PR just inside and one just outside each window (1, 3, 7 days), and one question per window
const STATE = structuredClone(BASE);
STATE.recent = [23 * H, 25 * H, 71 * H, 73 * H, 6.9 * DAY, 7.1 * DAY].map((ago, i) => ({ n: 9001 + i, t: `PR ${i}`, at: iso(NOW - ago), cat: 'dev', sp: 1, row: null, rel: null }));
STATE.questions = STATE.questions.map((q, i) => ({ ...q, days: [1, 3, 7][i] }));
STATE.questions.push({ ...STATE.questions[0], id: 'Q-099', days: 8 });
// the scope in SP: items × spPerItem; the PoC as is, the rest as one sum
STATE.scope = { since: iso(NOW - 7 * DAY), spPerItem: 0.5, releases: [{ release: 'PoC', was: 100, now: 80 }, { release: 'MVP', was: 40, now: 60 }, { release: 'v1', was: 10, now: 11 }],
  poc: [{ id: 'BUD-21', title: 'Правила', was: 20, now: 30 }], next: null };

// gh: a stub GitHub for a browser with the owner's key: { login, issues, fail, failWrites }; every request is kept in gh.calls
async function open({ visit = null, range = null, gh = null } = {}) {
  const errors = [], vc = new VirtualConsole();
  vc.on('jsdomError', (e) => { if (!/Not implemented: Window's scrollTo/u.test(e.message)) errors.push(e.message); });
  const dom = new JSDOM(PAGE, { runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://owner.example/', virtualConsole: vc,
    beforeParse(w) {
      if (visit) w.localStorage.setItem('willowsum-dash-visit', JSON.stringify({ seen: visit }));
      if (range) w.localStorage.setItem('willowsum-dash-visit-range', range);
      const RealDate = w.Date;
      w.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [NOW])); } static now() { return NOW; } };
      w.Element.prototype.scrollIntoView = () => {};
      if (gh) w.localStorage.setItem('willowsum-dash-token', 'github_pat_views');
      w.fetch = async (url, opt = {}) => {
        if (url === 'state.json') return { ok: true, json: async () => structuredClone(STATE) };
        if (!gh) throw new Error(`unexpected fetch ${url}`);
        gh.calls.push({ url, method: opt.method ?? 'GET', body: opt.body ? JSON.parse(opt.body) : null });
        if (gh.fail || (gh.failWrites && opt.method)) return { ok: false, status: 500, json: async () => ({ message: 'down' }) };
        if (url === 'https://api.github.com/user') return { ok: true, json: async () => ({ login: gh.login }) };
        if (url.includes('/issues?')) return { ok: true, json: async () => structuredClone(gh.issues) };
        if (opt.method === 'POST') return { ok: true, json: async () => ({ number: 77 }) };
        if (opt.method === 'PATCH') return { ok: true, json: async () => ({}) };
        throw new Error(`unexpected fetch ${url}`);
      };
    } });
  await tick(200);
  assert.deepEqual(errors, []);
  return dom.window;
}
const doc = (w) => w.document;
const pressed = (w) => [...doc(w).querySelectorAll('#visittabs button')].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.r);
const tiles = (w) => [...doc(w).querySelectorAll('#visitbox .tile')];
const prsShown = (w) => Number(tiles(w)[0].querySelector('b').textContent);
const prLinks = (w) => [...tiles(w)[0].querySelectorAll('a')].map((a) => a.textContent);
const qShown = (w) => [...tiles(w)[2].querySelectorAll('a')].map((a) => a.textContent);
const click = async (w, r) => { doc(w).querySelector(`#visittabs button[data-r="${r}"]`).click(); await tick(); };

describe('«Що змінилося»: the period tabs (owner, 2026-12-07)', () => {
  it('without a previous visit: tabs 1, 3, 7 days, the day first', async () => {
    const w = await open();
    assert.deepEqual([...doc(w).querySelectorAll('#visittabs button')].map((b) => b.dataset.r), ['1', '3', '7']);
    assert.deepEqual(pressed(w), ['1']);
  });
  it('each period keeps the PRs and questions inside it and drops the ones just outside', async () => {
    const w = await open();
    assert.equal(prsShown(w), 1);
    assert.deepEqual(prLinks(w), ['#9001']);
    assert.deepEqual(qShown(w), ['Q-039']);
    await click(w, '3');
    assert.equal(prsShown(w), 3);
    assert.deepEqual(qShown(w).sort(), ['Q-039', 'Q-054']);
    await click(w, '7');
    assert.equal(prsShown(w), 5);
    assert.ok(!prLinks(w).includes('#9006'));
    assert.deepEqual(qShown(w).sort(), ['Q-039', 'Q-054', 'Q-055']);
    assert.deepEqual(pressed(w), ['7']);
  });
  it('the choice is remembered and comes back on the next open', async () => {
    const w = await open();
    await click(w, '3');
    assert.equal(w.localStorage.getItem('willowsum-dash-visit-range'), '3');
    const w2 = await open({ range: '3' });
    assert.deepEqual(pressed(w2), ['3']);
    assert.equal(prsShown(w2), 3);
  });
  it('with a previous visit: «з минулого візиту» first and chosen, counting from that visit', async () => {
    const visit = { at: iso(NOW - 50 * H), cur: STATE.current.key, spDone: STATE.current.spDone, qs: ['Q-039', 'Q-054', 'Q-055'], pct: 0.5, st: {} };
    const w = await open({ visit });
    assert.deepEqual([...doc(w).querySelectorAll('#visittabs button')].map((b) => b.dataset.r), ['visit', '1', '3', '7']);
    assert.deepEqual(pressed(w), ['visit']);
    assert.equal(prsShown(w), 2); // 23 h and 25 h ago; 71 h is before the visit
    assert.deepEqual(qShown(w), ['Q-099']); // new since the visit, though 8 days old
    const w2 = await open({ visit, range: 'nonsense' });
    assert.deepEqual(pressed(w2), ['visit']);
  });
});

describe('«Що змінилося»: one visit across the owner\'s devices (owner, 2026-12-07)', () => {
  const MARK = '<!-- dash-visit: ';
  const v = (ago, qs = ['Q-039', 'Q-054', 'Q-055']) => ({ at: iso(NOW - ago), cur: STATE.current.key, spDone: STATE.current.spDone, qs, pct: 0.5, st: {} });
  const TITLE = 'Дашборд: позначка візиту (службова)';
  const HEAD = 'Службова позначка дашборда власника: час і цифри вашого останнього візиту, щоб «Що змінилося» рахувало візити з телефона й комп\'ютера разом. Сторінка сама оновлює цей текст; відповідати тут не треба.\n\n';
  const ours = (n, value) => ({ number: n, state: 'closed', title: TITLE, body: `${HEAD}${MARK}${value} -->` });
  const issue = (st, n = 5) => ours(n, encodeURIComponent(JSON.stringify(st)));
  const stub = (issues, login = 'Owner') => ({ login, issues, calls: [] });
  const writes = (gh) => gh.calls.filter((c) => c.method !== 'GET');
  const stored = (body) => JSON.parse(decodeURIComponent(body.split(MARK)[1].split(' -->')[0]));
  const local = (w) => JSON.parse(w.localStorage.getItem('willowsum-dash-visit'));

  it('a visit from the phone counts on the computer: compared with it, and the new visit is written back once', async () => {
    const phone = v(50 * H, ['Q-039', 'Q-054', 'Q-055', 'Q-1<i data-pwn>']);
    const gh = stub([{ number: 4, body: 'інша відповідь <!-- owner-key: q:Q-039 -->' }, issue({ seen: phone, cmp: null })]);
    const w = await open({ gh });
    assert.deepEqual(pressed(w), ['visit']);
    assert.equal(prsShown(w), 2);
    assert.match(doc(w).querySelector('#visitwhen').textContent, /^з /u);
    assert.match(doc(w).querySelector('#visitnote').textContent, /з будь-якого вашого пристрою/u);
    // a text from the issue shows as text
    assert.match(tiles(w)[2].textContent, /Q-1<i data-pwn>/u);
    assert.equal(doc(w).querySelectorAll('[data-pwn]').length, 0);
    assert.equal(local(w).cmp.at, phone.at);
    const wr = writes(gh);
    assert.equal(wr.length, 1);
    assert.equal(wr[0].method, 'PATCH');
    assert.match(wr[0].url, /\/issues\/5$/u);
    assert.deepEqual(Object.keys(wr[0].body), ['body']);
    const st = stored(wr[0].body.body);
    assert.equal(st.seen.at, iso(NOW));
    assert.equal(st.cmp.at, phone.at);
    assert.ok(!wr[0].body.body.includes('owner-key'), 'the visit is not an answer');
  });
  it('inside the same visit (under 2 hours) nothing is written: at most one write in 2 hours', async () => {
    const remote = { seen: v(1 * H), cmp: v(50 * H) };
    const gh = stub([issue(remote)]);
    const w = await open({ visit: v(24 * H), gh });
    assert.deepEqual(writes(gh), []);
    assert.equal(prsShown(w), 2); // since the phone's previous visit 50 h ago, not this browser's 24 h ago
    assert.deepEqual(local(w), remote);
  });
  it('this browser\'s newer visit wins over an older one in the issue', async () => {
    const gh = stub([issue({ seen: v(80 * H), cmp: null })]);
    const w = await open({ visit: v(24 * H), gh });
    assert.equal(prsShown(w), 1); // 23 h ago only: since 24 h ago, not 80 h
    assert.equal(stored(writes(gh)[0].body.body).cmp.at, iso(NOW - 24 * H));
  });
  it('the first time, one closed issue is created for it', async () => {
    const gh = stub([]);
    await open({ visit: v(24 * H), gh });
    const [post, close] = writes(gh);
    assert.equal(post.method, 'POST');
    assert.match(post.url, /\/repos\/owner\/repo\/issues$/u);
    assert.ok(post.body.body.includes(MARK));
    assert.deepEqual([close.method, close.url.replace(/.*\/issues\//u, ''), close.body], ['PATCH', '77', { state: 'closed', state_reason: 'not_planned' }]);
    assert.equal(writes(gh).length, 2);
  });
  it('a broken or foreign value in the issue is ignored, and is replaced by this browser\'s', async () => {
    for (const bad of ['%%%', encodeURIComponent(JSON.stringify({ seen: { ...v(1 * H), qs: [1, 2] } })), encodeURIComponent('{"seen":{"at":"zzz"}}')]) {
      const gh = stub([ours(6, bad)]);
      const w = await open({ visit: v(24 * H), gh });
      assert.equal(prsShown(w), 1, bad);
      assert.equal(writes(gh)[0].method, 'PATCH');
    }
  });
  it('an owner issue that only quotes the marker, or has its title but another body, is never read or written', async () => {
    const answer = { number: 8, state: 'open', title: 'Відповідь', body: `приклад: \`${MARK}\` <!-- owner-key: q:Q-039 -->` };
    const quoted = { number: 9, state: 'open', title: 'Follow-up', body: `${HEAD}${MARK}${encodeURIComponent(JSON.stringify({ seen: v(1 * H), cmp: v(50 * H) }))} -->` };
    const lookalike = { number: 10, state: 'open', title: TITLE, body: `Інший текст\n${MARK}${encodeURIComponent(JSON.stringify({ seen: v(1 * H), cmp: v(50 * H) }))} -->` };
    const gh = stub([answer, quoted, lookalike, issue({ seen: v(80 * H), cmp: null })]);
    const w = await open({ visit: v(24 * H), gh });
    assert.equal(prsShown(w), 1); // since this browser's visit 24 h ago: the foreign values were not read
    const wr = writes(gh);
    assert.deepEqual(wr.map((c) => [c.method, c.url.replace(/.*\/issues\//u, '')]), [['PATCH', '5']]);
    const none = stub([answer, quoted, lookalike]);
    await open({ visit: v(24 * H), gh: none });
    assert.deepEqual(writes(none).map((c) => c.method), ['POST', 'PATCH']);
    assert.ok(writes(none).every((c) => !/\/issues\/(8|9|10)$/u.test(c.url)));
  });
  it('a failed write leaves the page working and is not retried', async () => {
    const gh = { ...stub([issue({ seen: v(80 * H), cmp: null })]), failWrites: true };
    const w = await open({ visit: v(24 * H), gh }); // open() asserts no page errors
    assert.equal(prsShown(w), 1);
    assert.deepEqual(pressed(w), ['visit']);
    await click(w, '3');
    await tick(50);
    assert.deepEqual(writes(gh).map((c) => c.method), ['PATCH']);
    const first = { ...stub([]), failWrites: true };
    await open({ visit: v(24 * H), gh: first });
    assert.deepEqual(writes(first).map((c) => c.method), ['POST']); // no close of an issue that was not created
  });
  it('a tab click only redraws: it writes nothing', async () => {
    const gh = stub([issue({ seen: v(1 * H), cmp: v(50 * H) })]);
    const w = await open({ gh });
    for (const r of ['1', '3', '7', 'visit']) await click(w, r);
    await tick(50);
    assert.deepEqual(writes(gh), []);
    assert.deepEqual(pressed(w), ['visit']);
  });
  it('another person\'s key or a GitHub failure leaves this browser\'s count and writes nothing', async () => {
    const other = stub([issue({ seen: v(1 * H), cmp: v(50 * H) })], 'someone-else');
    const w = await open({ visit: v(24 * H), gh: other });
    assert.equal(prsShown(w), 1);
    assert.deepEqual(other.calls.filter((c) => c.url.includes('issues?creator=owner&state=all&sort=')), []);
    assert.deepEqual(writes(other), []);
    const down = { ...stub([]), fail: true };
    const w2 = await open({ visit: v(24 * H), gh: down });
    assert.equal(prsShown(w2), 1);
    assert.deepEqual(writes(down), []);
    assert.match(doc(w2).querySelector('#visitnote').textContent, /з цього браузера/u);
  });
});

describe('the scope table in SP (owner, 2026-12-07: «в СП, а не в пунктах»)', () => {
  const rows = (table) => [...table.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent.trim()));
  it('items × spPerItem; the PoC as is, the other releases as one sum; the features in SP too', async () => {
    const w = await open();
    const [rel, feats] = doc(w).querySelectorAll('#scopebox table');
    assert.deepEqual(rows(rel),
      [['PoC', '50', '40', '−10'], ['Інші релізи разом', '25', '36', '+11']]);
    assert.deepEqual(rows(feats).map((r) => r.slice(1)), [['10', '15', '+5']]);
    assert.match(doc(w).querySelector('#scopebox').textContent, /у SP/u);
  });
  it('in items when no release card is sized (no spPerItem)', async () => {
    const save = STATE.scope.spPerItem;
    STATE.scope.spPerItem = null;
    try {
      const w = await open();
      assert.deepEqual([...doc(w).querySelector('#scopebox table tbody tr').querySelectorAll('td')].map((td) => td.textContent.trim()), ['PoC', '100', '80', '−20']);
      assert.match(doc(w).querySelector('#scopebox').textContent, /у пунктів/u);
    } finally { STATE.scope.spPerItem = save; }
  });
});

describe('the forecast chart keeps the PoC (owner, 2026-12-07: «він все одно має відображатись»)', () => {
  it('release 1 is the first row, with its merged rows and SP', async () => {
    const w = await open();
    const first = doc(w).querySelector('#fc li');
    const dev = STATE.releases[0].phases.dev;
    assert.match(first.querySelector('.nm').textContent, new RegExp(`^1\\. ${STATE.releases[0].name}`, 'u'));
    assert.match(first.textContent, new RegExp(`злито ${dev.rowsClosed} з ${dev.rows} рядків`, 'u'));
    assert.match(first.textContent, new RegExp(`${dev.spClosed} з ${dev.spPlan} SP злито`, 'u'));
    assert.equal(doc(w).querySelectorAll('#fc li').length, STATE.limit.forecast.length + 1);
  });
});
