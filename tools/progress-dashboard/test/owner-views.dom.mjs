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
// the probe fixture carries a promotion and a reset so the escape probe reaches their rows; the views here start without them
Object.assign(STATE.limit, { promo: null, lastExtraReset: null });
STATE.recent = [23 * H, 25 * H, 71 * H, 73 * H, 6.9 * DAY, 7.1 * DAY].map((ago, i) => ({ n: 9001 + i, t: `PR ${i}`, at: iso(NOW - ago), cat: 'dev', sp: 1, row: null, rel: null }));
STATE.questions = STATE.questions.map((q, i) => ({ ...q, days: [1, 3, 7][i] }));
STATE.questions.push({ ...STATE.questions[0], id: 'Q-099', days: 8 });
// the scope in SP: items × spPerItem; the PoC as is, the rest as one sum
STATE.scope = { since: iso(NOW - 7 * DAY), spPerItem: 0.5, releases: [{ release: 'PoC', was: 100, now: 80 }, { release: 'MVP', was: 40, now: 60 }, { release: 'v1', was: 10, now: 11 }],
  poc: [{ id: 'BUD-21', title: 'Правила', was: 20, now: 30 }], next: null };

// gh: a stub GitHub for a browser with the owner's key: { login, issues, fail, failWrites }; every request is kept in gh.calls
// pulls: public PR bodies by number for the screenshot viewer ({ '1175': 'body' }, or 'down'); folded: stored folds
// state: the state.json served, or a function of the read's number (0 is the page's first read); poll: the page's poll
// interval in ms (the reload is counted in w.__reloads instead of reloading jsdom)
async function open({ visit = null, range = null, gh = null, pulls = null, folded = null, seen = null, state = STATE, poll = null } = {}) {
  let reads = 0;
  const errors = [], vc = new VirtualConsole();
  vc.on('jsdomError', (e) => { if (!/Not implemented: Window's scrollTo/u.test(e.message)) errors.push(e.message); });
  const dom = new JSDOM(PAGE, { runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://owner.example/', virtualConsole: vc,
    beforeParse(w) {
      if (visit) w.localStorage.setItem('willowsum-dash-visit', JSON.stringify({ seen: visit }));
      if (range) w.localStorage.setItem('willowsum-dash-visit-range', range);
      const RealDate = w.Date;
      w.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [NOW])); } static now() { return NOW; } };
      w.Element.prototype.scrollIntoView = () => {};
      if (folded) w.localStorage.setItem('willowsum-dash-fold', JSON.stringify(folded));
      if (seen) w.localStorage.setItem('willowsum-dash-seen-shots', seen);
      // jsdom has no modal dialogs: the part of them the page uses
      w.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
      w.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); this.dispatchEvent(new w.Event('close')); };
      w.Image = class { set src(v) { (w.__pre ??= []).push(v); } };
      if (gh) w.localStorage.setItem('willowsum-dash-token', 'github_pat_views');
      if (poll) w.__dashPoll = poll;
      w.__reloads = 0; w.__dashReload = () => { w.__reloads++; };
      // the page's poll timers must not keep the test process alive
      w.setInterval = (f, ms) => setInterval(f, ms).unref();
      w.fetch = async (url, opt = {}) => {
        if (url === 'state.json') { const n = reads++; return { ok: true, json: async () => structuredClone(typeof state === 'function' ? state(n) : state) }; }
        const pr = /^https:\/\/api\.github\.com\/repos\/owner\/repo\/pulls\/(\d+)$/u.exec(url)?.[1];
        if (pr && pulls) { (w.__pulls ??= []).push({ pr, auth: opt.headers?.Authorization ?? null });
          return pulls === 'down' ? { ok: false, status: 403, json: async () => ({}) } : { ok: true, json: async () => ({ body: pulls[pr] ?? '' }) }; }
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
  it('release 1 is the first row, with its merged rows', async () => {
    const w = await open();
    const first = doc(w).querySelector('#rel > li');
    const dev = STATE.releases[0].phases.dev;
    assert.match(first.querySelector('.nm').textContent, new RegExp(`^${STATE.releases[0].name}`, 'u'));
    assert.match(first.querySelector('.fcl').textContent, new RegExp(`злито ${dev.rowsClosed} з ${dev.rows} рядків`, 'u'));
  });
});

describe('«Коли буде готовий кожен реліз» and «Усі релізи» are one section (owner, 2026-12-10)', () => {
  it('every release row carries its forecast line; the limit section only links to it', async () => {
    const w = await open(), d = doc(w);
    assert.equal(d.getElementById('fc'), null);
    assert.equal(d.getElementById('fcmore'), null);
    assert.equal(d.querySelector('#limit a[href="#releases"]').textContent, 'Коли буде готовий кожен реліз →');
    const rows = [...d.querySelectorAll('#rel > li')];
    assert.equal(rows.length, STATE.releases.length);
    assert.ok(rows.every((li) => li.querySelector('summary > .fcl .tl')));
    const f = STATE.limit.forecast.find((x) => x.eta && !x.unknown), i = STATE.releases.findIndex((r) => r.key === f.key);
    assert.match(rows[i].querySelector('.fcl .when').textContent, /^до ≈/u);
    assert.ok(rows[i].querySelector('.fcl .rg') && rows[i].querySelector('.fcl .md'));
    assert.ok(d.getElementById('fcaxis').querySelector('.tl span'));
    assert.ok(rows.every((li) => !li.querySelector('details').open), 'the list reads as a chart: every release starts folded');
    const ids = [...d.querySelectorAll('.grid > section')].map((s) => s.id);
    assert.equal(ids.indexOf('releases'), ids.indexOf('limit') + 1);
  });
});

describe('«Що потрібно від вас»: every item and condition folds (owner, 2026-12-07)', () => {
  it('items start open, conditions start closed; what the owner changed is kept in this browser', async () => {
    const w = await open(), items = [...doc(w).querySelectorAll('#todo > li > details.fi')];
    assert.equal(items.length, STATE.focus.length);
    assert.ok(items.every((d) => d.open));
    const conds = [...doc(w).querySelectorAll('#todo details.cond')];
    assert.ok(conds.length > 0 && conds.every((d) => !d.open));
    items[0].open = false; conds[0].open = true;
    await tick(20);
    const kept = JSON.parse(w.localStorage.getItem('willowsum-dash-fold'));
    assert.deepEqual(kept.sort(), [items[0].dataset.fold, conds[0].dataset.fold].sort());
    const w2 = await open({ folded: kept }), again = [...doc(w2).querySelectorAll('#todo > li > details.fi')];
    assert.equal(again[0].open, false);
    assert.ok(again.slice(1).every((d) => d.open));
    const c2 = [...doc(w2).querySelectorAll('#todo details.cond')];
    assert.equal(c2[0].open, true);
    assert.ok(c2.slice(1).every((d) => !d.open));
    c2[0].open = false;
    await tick(20);
    assert.deepEqual(JSON.parse(w2.localStorage.getItem('willowsum-dash-fold')), [items[0].dataset.fold]);
  });
  it('the PoC conditions are one list: each owner condition is a row of it that unfolds to its instructions (owner, 2026-12-07)', async () => {
    const w = await open(), poc = STATE.focus.find((f) => f.kind === 'poc');
    const list = doc(w).querySelectorAll('#todo ul.pocall');
    assert.equal(list.length, 1);
    const rows = [...list[0].children];
    assert.equal(rows.length, new Set([...poc.all, ...poc.items].map((c) => c.cond)).size);
    for (const a of poc.items) {
      const d = list[0].querySelector(`details.cond[data-fold="p:${a.cond}"]`);
      assert.ok(d, `condition ${a.cond} unfolds`);
      assert.match(d.querySelector('summary').textContent, new RegExp(`${a.cond}\\.`, 'u'));
    }
    assert.equal(doc(w).querySelectorAll('#todo details.cond').length, poc.items.length);
    assert.doesNotMatch(doc(w).getElementById('todo').textContent, /Умова \d\./u);
  });
  it('a condition the owner already answered says so on its row (owner, 2026-12-11)', async () => {
    const S = structuredClone(STATE), poc = S.focus.find((f) => f.kind === 'poc'), a = poc.items[0];
    const c = { cond: a.cond, what: a.what, who: 'sent', status: 'ви надіслали 10.12, ведучий ще не обробив' };
    poc.all = [...(poc.all ?? []).filter((x) => x.cond !== a.cond), c];
    const w = await open({ state: S }), row = doc(w).querySelector(`#todo details.cond[data-fold="p:${c.cond}"] summary`) ?? [...doc(w).querySelectorAll('#todo ul.pocall li')].find((li) => li.textContent.includes(`${c.cond}.`));
    assert.equal(row.querySelector('.chip').textContent, 'надіслано');
    assert.ok(row.querySelector('.chip').classList.contains('now'));
    assert.match(row.textContent, /ви надіслали 10\.12, ведучий ще не обробив/u);
  });
  it('once conditions 2 and 4 are sent, the scenario block starts closed and says the answers are in (owner, 2026-12-11)', async () => {
    const S = structuredClone(STATE), poc = S.focus.find((f) => f.kind === 'poc'), q = (w) => doc(w).querySelector('#todo details.qc .scn')?.closest('details.qc');
    const set = (who) => { poc.all = [...(poc.all ?? []).filter((x) => x.cond !== '2' && x.cond !== '4'), { cond: '2', what: 'x', who, status: '' }, { cond: '4', what: 'y', who: 'sent', status: '' }]; };
    if (!poc.items.some((a) => a.cond === '2')) poc.items.push({ cond: '2', what: 'x' });
    if (!poc.scenarios?.length) poc.scenarios = [{ n: '1', name: 'Вхід', src: '', steps: '', yes: '' }];
    set('owner'); let d = q(await open({ state: S }));
    assert.ok(d.open); assert.match(d.textContent, /відповісти «так» \/ «ні»/u);
    set('sent'); d = q(await open({ state: S }));
    assert.ok(!d.open); assert.match(d.querySelector('summary').textContent, /відповіді надіслано, чекає ведучого/u);
  });
  it('the title and the note of an item stay visible in its summary; the answer forms are inside', async () => {
    const w = await open(), d = doc(w).querySelector('#todo > li > details.fi');
    assert.equal(d.querySelector('summary b').textContent, STATE.focus[0].title);
    assert.ok(!d.querySelector('summary form'));
  });
  it('a damaged fold list opens every item and leaves the conditions closed', async () => {
    const w = await open({ folded: { not: 'a list' } });
    assert.ok([...doc(w).querySelectorAll('#todo details.fi')].every((d) => d.open));
    assert.ok([...doc(w).querySelectorAll('#todo details.cond')].every((d) => !d.open));
  });
});

describe('«Що нового в продукті»: screenshots open in a viewer on the page (owner, 2026-12-07)', () => {
  const SH = structuredClone(STATE);
  SH.shots = [{ at: iso(NOW - DAY), subject: 'ACC-07: очищення (#1311)', pr: '1311', files: ['docs/validation/screenshots/a-1280.png', 'docs/validation/screenshots/b-1280.png'] },
    { at: iso(NOW - 2 * DAY), subject: 'CHT-02: графік (#1175)', pr: '1175', files: ['docs/validation/screenshots/c-1280.png'] }];
  const BODIES = { 1311: 'Опис\n- `a-1280.png`: блок без накладання;\n- `b-1280.png` — діалог <img src=x onerror=alert(1)> з **підказкою**.', 1175: 'нічого про знімки' };
  const thumbs = (w) => [...doc(w).querySelectorAll('#newsbox .shots a')];
  const dlg = (w) => doc(w).getElementById('shotdlg');
  const txt = (w, id) => doc(w).getElementById(id).textContent;
  it('a click opens the shot in the dialog, not in a new window, with its PR line under it as text', async () => {
    const w = await open({ state: SH, pulls: BODIES }), ev = new w.MouseEvent('click', { bubbles: true, cancelable: true });
    thumbs(w)[0].querySelector('img').dispatchEvent(ev);
    await tick(20);
    assert.ok(ev.defaultPrevented, 'the link does not open a new window');
    assert.ok(dlg(w).open);
    assert.equal(doc(w).getElementById('sdimg').getAttribute('src'), 'https://raw.githubusercontent.com/owner/repo/main/docs/validation/screenshots/a-1280.png');
    assert.equal(txt(w, 'sdpos'), 'Знімок 1 з 3');
    assert.equal(txt(w, 'sdtitle'), 'ACC-07: очищення');
    assert.equal(txt(w, 'sddesc'), 'блок без накладання');
    assert.match(txt(w, 'sdmeta'), /a-1280\.png · .* · PR #1311/u);
    assert.deepEqual(w.__pulls, [{ pr: '1311', auth: null }], 'the PR body is read once, without the owner key');
  });
  it('the arrows, the keys and a swipe go through all the week\'s shots and wrap around; the PR body is read once per PR', async () => {
    const w = await open({ state: SH, pulls: BODIES });
    thumbs(w)[0].click();
    doc(w).getElementById('sdnext').click(); await tick(20);
    assert.equal(txt(w, 'sdpos'), 'Знімок 2 з 3');
    assert.equal(txt(w, 'sddesc'), 'діалог <img src=x onerror=alert(1)> з підказкою');
    assert.equal(dlg(w).querySelectorAll('img').length, 1, 'the PR text adds no element');
    dlg(w).dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); await tick(20);
    assert.equal(txt(w, 'sdpos'), 'Знімок 3 з 3');
    assert.equal(txt(w, 'sddesc'), 'В описі PR цей знімок окремо не пояснено.');
    doc(w).getElementById('sdnext').click(); await tick(20);
    assert.equal(txt(w, 'sdpos'), 'Знімок 1 з 3');
    dlg(w).dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); await tick(20);
    assert.equal(txt(w, 'sdpos'), 'Знімок 3 з 3');
    const touch = (type, x) => { const e = new w.Event(type, { bubbles: true }); e[type === 'touchstart' ? 'touches' : 'changedTouches'] = [{ clientX: x }]; dlg(w).dispatchEvent(e); };
    touch('touchstart', 300); touch('touchend', 100); await tick(20);
    assert.equal(txt(w, 'sdpos'), 'Знімок 1 з 3', 'a swipe to the left shows the next shot');
    touch('touchstart', 100); touch('touchend', 300); await tick(20);
    assert.equal(txt(w, 'sdpos'), 'Знімок 3 з 3');
    assert.deepEqual(w.__pulls.map((c) => c.pr).sort(), ['1175', '1311']);
  });
  it('the close button and a click outside the shot close it; a ctrl-click still opens the file in a new tab', async () => {
    const w = await open({ state: SH, pulls: BODIES });
    thumbs(w)[1].click(); assert.ok(dlg(w).open);
    doc(w).getElementById('sdclose').click(); assert.ok(!dlg(w).open);
    thumbs(w)[1].click(); dlg(w).click(); assert.ok(!dlg(w).open);
    const ev = new w.MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
    thumbs(w)[0].dispatchEvent(ev);
    assert.ok(!ev.defaultPrevented && !dlg(w).open);
  });
  it('when GitHub does not answer, the viewer says so and still shows the shot', async () => {
    const w = await open({ state: SH, pulls: 'down' });
    thumbs(w)[0].click(); await tick(20);
    assert.ok(dlg(w).open);
    assert.match(txt(w, 'sddesc'), /не завантажився/u);
  });
});

describe('«Як змінився прогноз»: «чому?» next to a shift (owner, 2026-12-07)', () => {
  const rowOf = (w, key) => doc(w).getElementById(`why-${key}`);
  it('a shift has a «чому?» link that shows and hides its reason; a release without a shift has none', async () => {
    const w = await open(), links = [...doc(w).querySelectorAll('#fchist .whylink')];
    assert.ok(links.length > 0);
    assert.equal(links.length, doc(w).querySelectorAll('#fchist .whyrow').length);
    const a = links[0], row = doc(w).getElementById(a.getAttribute('aria-controls'));
    assert.ok(row.hidden);
    a.click(); assert.ok(!row.hidden); assert.equal(a.getAttribute('aria-expanded'), 'true');
    a.click(); assert.ok(row.hidden);
    for (const tr of doc(w).querySelectorAll('#fchist tbody tr:not(.whyrow)')) assert.equal(!!tr.querySelector('.whylink'), !/без змін|новий/u.test(tr.textContent));
  });
  it('an old point without its breakdown says so and gives the current numbers', async () => {
    const w = await open(), r = STATE.limit.forecast.find((x) => x.key === 'accounts');
    assert.match(rowOf(w, 'accounts').textContent, new RegExp(`не збережено.*Зараз: ${r.sp} SP у релізі, ${r.cumSp - r.sp} SP перед ним`, 'u'));
  });
  it('with the breakdown: the release\'s own SP, the SP before it and the speed, each only when it changed', async () => {
    const S = structuredClone(STATE), f = (k) => S.limit.forecast.find((x) => x.key === k), sw = S.limit.spPerWeek.mid;
    S.fcHistory[0].why = { sp: { accounts: f('accounts').sp - 10, import: f('import').sp }, before: { accounts: 0, import: f('import').cumSp - f('import').sp }, spw: sw };
    const w = await open({ state: S });
    assert.match(rowOf(w, 'accounts').textContent, /Обсяг самого релізу: .* → .* SP \(\+10\)/u);
    assert.doesNotMatch(rowOf(w, 'accounts').textContent, /Релізи перед ним|Швидкість/u);
    assert.ok(rowOf(w, 'accounts').querySelector('a[href="#scope"]'));
    assert.match(rowOf(w, 'import').textContent, /майже не змінились: дата перейшла через межу тижня/u);
    S.fcHistory[0].why.spw = sw * 1.5;
    const w2 = await open({ state: S });
    assert.match(rowOf(w2, 'import').textContent, /Швидкість: .* → .* SP за тиждень ліміту \(−/u);
  });
});

describe('«Що нового»: «Переглянув» hides a PR\'s shots on this device (owner, 2026-12-10: «кнопку типу подивився, більше не показувати»)', () => {
  const SH = structuredClone(STATE);
  SH.shots = [{ at: iso(NOW - DAY), subject: 'DS-24: аркуш (#1406)', pr: '1406', files: ['docs/design/s1l/g-button.png', 'docs/design/s1l/g-dialog.png'] },
    { at: iso(NOW - 2 * DAY), subject: 'CHT-02: графік (#1175)', pr: '1175', files: ['docs/validation/screenshots/c-1280.png'] },
    { at: iso(NOW - 3 * DAY), subject: 'BUD-07: підказка', pr: null, files: ['docs/validation/screenshots/d-1280.png'] }];
  const cards = (w) => [...doc(w).querySelectorAll('#newsbox details.qc .qtitle')].map((e) => e.textContent);
  const chip = (w) => doc(w).getElementById('newswhen').textContent;
  const stored = (w) => JSON.parse(w.localStorage.getItem('willowsum-dash-seen-shots'));
  it('one PR: its card goes, the count and the viewer skip it, it is kept for the next visit; «Показати переглянуті» brings it back marked', async () => {
    const w = await open({ state: SH });
    assert.deepEqual(cards(w), ['DS-24: аркуш', 'CHT-02: графік', 'BUD-07: підказка']);
    doc(w).querySelector('#newsbox button[data-seen="1406"]').click();
    assert.deepEqual(cards(w), ['CHT-02: графік', 'BUD-07: підказка']);
    assert.equal(chip(w), '2 PR · 2 знімки · 1 переглянуто');
    assert.deepEqual(stored(w), ['1406']);
    doc(w).querySelector('#newsbox .shots a[data-i="0"]').click(); await tick(20);
    assert.equal(doc(w).getElementById('sdpos').textContent, 'Знімок 1 з 2', 'the viewer goes through the unseen shots only');
    doc(w).getElementById('sdclose').click();
    doc(w).getElementById('seenall').click();
    assert.deepEqual(cards(w), ['DS-24: аркуш', 'CHT-02: графік', 'BUD-07: підказка']);
    const back = doc(w).querySelectorAll('#newsbox details.qc')[0];
    assert.equal(back.open, false);
    assert.match(back.querySelector('summary').textContent, /переглянуто/u);
    assert.equal(back.querySelector('button[data-seen]'), null);
    assert.equal(doc(w).getElementById('seenall').textContent, 'Сховати переглянуті');
  });
  it('«Переглянув усе» hides the week, a PR without a number included; the next visit starts with them hidden', async () => {
    const w = await open({ state: SH });
    doc(w).getElementById('seenevery').click();
    assert.deepEqual(cards(w), []);
    assert.match(doc(w).getElementById('newsbox').textContent, /Усе нове за тиждень ви вже переглянули/u);
    assert.equal(doc(w).getElementById('seenall').textContent, 'Показати переглянуті (3)');
    const w2 = await open({ state: SH, seen: JSON.stringify(stored(w)) });
    assert.deepEqual(cards(w2), []);
    assert.equal(chip(w2), '0 PR · 0 знімків · 3 переглянуто');
  });
  it('a damaged or non-string store hides nothing', async () => {
    for (const seen of ['{not json', '[1406, {"a":1}]']) assert.equal((await open({ state: SH, seen })).document.querySelectorAll('#newsbox details.qc').length, 3);
  });
});

describe('security review #1317: the screenshot viewer\'s request and text stay bounded', () => {
  const SH = structuredClone(STATE);
  SH.shots = [{ at: iso(NOW - DAY), subject: 'ACC-07: очищення (#1311)', pr: '1311', files: ['docs/validation/screenshots/a-1280.png'] },
    { at: iso(NOW - 2 * DAY), subject: 'X: інше', pr: '12/../../../user', files: ['docs/validation/screenshots/z-1280.png'] }];
  const gh = () => ({ login: 'owner', issues: [], calls: [] });
  it('with the owner key in this browser, the PR body request still carries no key and goes to pulls/<digits> only', async () => {
    const g = gh(), w = await open({ state: SH, pulls: { 1311: '- `a-1280.png`: x' }, gh: g });
    doc(w).querySelector('#newsbox .shots a[data-i="0"]').click(); await tick(20);
    assert.deepEqual(w.__pulls, [{ pr: '1311', auth: null }]);
    assert.ok(!g.calls.some((c) => /\/pulls\//u.test(c.url)), 'no PR request goes through the keyed API');
  });
  it('a PR number that is not digits sends no request and adds no PR link', async () => {
    const g = gh(), w = await open({ state: SH, pulls: {}, gh: g });
    doc(w).querySelector('#newsbox .shots a[data-i="1"]').click(); await tick(20);
    assert.equal(w.__pulls, undefined);
    assert.ok(!g.calls.some((c) => /pulls|\.\./u.test(c.url)), "nothing else was requested for it");
    assert.equal(doc(w).querySelector('#sdmeta a'), null);
  });
  it('the text under a shot is at most 400 characters', async () => {
    const w = await open({ state: SH, pulls: { 1311: `- \`a-1280.png\`: ${'я'.repeat(1000)}` } });
    doc(w).querySelector('#newsbox .shots a[data-i="0"]').click(); await tick(20);
    const t = doc(w).getElementById('sddesc').textContent;
    assert.equal(t.length, 400); assert.ok(t.endsWith('…'));
  });
});

describe('security review #1317: fold keys and the stored fold list', () => {
  it('a condition number with markup stays inside its data-fold attribute', async () => {
    const S = structuredClone(STATE), poc = S.focus.find((f) => f.kind === 'poc');
    poc.items[0].cond = '1"><i data-pwn="c">';
    const w = await open({ state: S });
    assert.equal(doc(w).querySelector('[data-pwn]'), null);
    assert.ok(doc(w).querySelector('#todo details.cond').dataset.fold.startsWith('p:1"'));
  });
  it('the stored fold list keeps only strings, at most 100', async () => {
    const w = await open({ folded: [{ x: 1 }, 7, ...Array.from({ length: 150 }, (_, i) => `t:none:${i}`)] });
    const d = doc(w).querySelector('#todo > li > details.fi'); d.open = false; await tick(20);
    const kept = JSON.parse(w.localStorage.getItem('willowsum-dash-fold'));
    assert.ok(kept.every((k) => typeof k === 'string'));
    assert.ok(kept.length <= 101);
  });
});

describe('a source waiting for a manual step of the lead is named on top (owner, 2026-12-11)', () => {
  const ans = (n, hours, state = 'open') => ({ n, title: `Відповідь ${n}`, state, created: iso(NOW - hours * H), closed: null, comments: 0, keys: [`q:Q-${n}`], by: 'owner', app: false, reason: null });
  it('the cost batch more than 3 h behind, and owner answers open for more than 2 h', async () => {
    const w = await open({ state: { ...STATE, dataq: { ...STATE.dataq, ledgerLagH: 16.7 }, answers: [ans(901, 30), ans(902, 5), ans(903, 1), ans(904, 40, 'closed')] } });
    const bar = doc(w).getElementById('lag');
    assert.equal(bar.hidden, false);
    const t = bar.textContent;
    assert.match(t, /Чекає ручного кроку ведучого/u);
    assert.match(t, /Витрати записано лише до .*\(17 год тому\)/u);
    assert.match(t, /2 ваші відповіді чекають ведучого понад 2 год/u);
  });
  it('nothing behind: no bar', async () => {
    const w = await open({ state: { ...STATE, dataq: { ...STATE.dataq, ledgerLagH: 2 }, answers: [ans(903, 1)] } });
    assert.equal(doc(w).getElementById('lag').hidden, true);
  });
  it('only the owner\'s own answers count: not an issue by someone else, not one posted by an app', async () => {
    const w = await open({ state: { ...STATE, dataq: { ...STATE.dataq, ledgerLagH: 2 }, answers: [{ ...ans(905, 30), by: 'someone-else' }, { ...ans(906, 30), app: true }] } });
    assert.equal(doc(w).getElementById('lag').hidden, true);
  });
});

describe('the page refreshes itself (owner, 2026-12-11: «щоб вони не одноразово оновились, а робили це регулярно»)', () => {
  const newer = (n) => (n ? { ...STATE, asOf: iso(NOW + 10 * 60e3), sha: 'beef0001' } : STATE);
  it('a newer build on the server reloads an idle page and keeps the scroll position', async () => {
    const w = await open({ state: newer, poll: 30 });
    w.scrollY = 640;
    await tick(120);
    assert.ok(w.__reloads >= 1);
    assert.equal(w.sessionStorage.getItem('willowsum-dash-scroll'), '640');
  });
  it('the same build, or an older one, changes nothing', async () => {
    for (const later of [STATE, { ...STATE, asOf: iso(NOW - H), sha: 'old00001' }]) {
      const w = await open({ state: (n) => (n ? later : STATE), poll: 30 });
      await tick(120);
      assert.equal(w.__reloads, 0);
      assert.equal(doc(w).getElementById('fresh').hidden, true);
    }
  });
  it('while the owner is typing an answer: no reload, a bar offers it, and its button reloads', async () => {
    const w = await open({ state: newer, poll: 400 }); // the first poll after open() has returned;
    const f = doc(w).createElement('textarea'); doc(w).body.append(f); f.value = 'мій варіант';
    await tick(500);
    assert.equal(w.__reloads, 0);
    const bar = doc(w).getElementById('fresh');
    assert.equal(bar.hidden, false);
    assert.match(bar.textContent, /Є свіжіші дані/u);
    bar.querySelector('[data-reload]').click();
    assert.equal(w.__reloads, 1);
  });
  it('an open screenshot viewer holds the reload back too', async () => {
    const w = await open({ state: newer, poll: 400 }); // the first poll after open() has returned;
    const d = doc(w).createElement('dialog'); doc(w).body.append(d); d.showModal();
    await tick(500);
    assert.equal(w.__reloads, 0);
    d.close(); d.remove();
    await tick(500);
    assert.ok(w.__reloads >= 1);
  });
  it('a saved scroll position is restored once and forgotten', async () => {
    const w = await open({ state: STATE });
    assert.equal(w.sessionStorage.getItem('willowsum-dash-scroll'), null);
  });
});

describe('dashboard audit (owner, 2026-12-12)', () => {
  const S = structuredClone(STATE);
  const [poc, acc] = S.releases;
  // a release whose waves are planned but not started (cloud after #1580) broke the whole list, and every section after it
  acc.phases.dev.status = 'planned';
  Object.assign(acc.est, { plan: 73, planLeft: 25, planUsd: 180 });
  Object.assign(poc.phases.dev, { rows: 58, rowsClosed: 56 });
  S.limit.forecast = S.limit.forecast.filter((f) => f.key !== 'poc');
  it('a release with planned waves renders, and the sections after it too', async () => {
    const w = await open({ state: S });
    const rel = doc(w).getElementById('rel');
    assert.equal(rel.querySelectorAll(':scope > li').length, S.releases.length);
    assert.match(rel.textContent, /Розробка заплановано/u);
    assert.doesNotMatch(doc(w).getElementById('load')?.textContent ?? '', /немає даних/u);
  });
  it('a release with wave rows shows their SP; the PoC in closing says «закриття», not «у роботі»', async () => {
    const w = await open({ state: S });
    const li = [...doc(w).querySelectorAll('#rel > li')];
    assert.match(li[1].querySelector('.meta').textContent, /^73 SP за планом · ≈\$180/u);
    assert.match(li[0].querySelector('.when').textContent, /^закриття.*злито 56 з 58 рядків/u);
  });
  it('the runway names the releases of its rows; the pace says its parts are SP', async () => {
    const w = await open({ state: S });
    assert.match(doc(w).getElementById('hero').textContent, /у відкритих рядках хвиль \(Текст 900 21, Текст 901 15 SP\)/u);
    assert.match(doc(w).getElementById('pacebox').textContent, /PR; SP: розробка 120/u);
  });
  it('the price cells read the price of the actual SP and its weeks (#1589 shape of relPrice)', async () => {
    const w = await open({ state: S });
    const tiles = doc(w).getElementById('limtiles').textContent, note = doc(w).getElementById('relnote').textContent;
    assert.match(tiles, /\$2,14 за SP за фактом × 1,16/u);
    assert.match(note, /ціна SP за фактом \(\$2,14, медіана 4 тижнів ліміту/u);
    assert.match(doc(w).getElementById('dataq').textContent, /Ціна оціненого SP[^]*?4 тижні/u);
    assert.doesNotMatch(tiles + note, /undefined|NaN/u);
  });
  // owner, 2026-12-12: «як рахується цей предікшн?» — the pace of this week, said where it comes from
  it('the limit hero names the pace and where it comes from', async () => {
    const T = structuredClone(STATE);
    T.limit.pace = { from: 'reading', days: 2.73, pct: 63 }; T.limit.perDay = 350.3; T.limit.idleDays = 2.4; T.limit.exhaustAt = '2026-12-14T15:00:00.000Z';
    const hero = (await open({ state: T })).document.getElementById('limhero').textContent;
    assert.match(hero, /За темпом ≈\$350 на день \(63% ліміту за 2,7 дн\. від скидання\) ліміт закінчиться/u);
    T.limit.pace = { from: 'record', days: 1.9, pct: null }; T.limit.idleDays = 0;
    assert.match((await open({ state: T })).document.getElementById('limhero').textContent, /\(записані сесії за 1,9 дн\. від скидання\) ліміту вистачить до скидання/u);
    T.limit.pace = { from: 'prevWeek', days: 7, pct: null };
    assert.match((await open({ state: T })).document.getElementById('limhero').textContent, /\(минулий тиждень ліміту\)/u);
    delete T.limit.pace; // a state.json built before the pace: no source is named rather than a wrong one
    const bare = (await open({ state: T })).document.getElementById('limhero').textContent;
    assert.match(bare, /на день ліміту вистачить/u);
    assert.doesNotMatch(bare, /минулий тиждень|\(\)|undefined/u);
  });
  // owner, 2026-12-12: «це треба відображати на борді серед усіх інших витрат»;
  // owner, 2026-12-15: every session is split by step — «але не лише ведучого, а всіх сессій»
  it('sessions outside the lead are split into the step categories, the note says how much they are, and the data check says when none are recorded', async () => {
    const T = structuredClone(STATE);
    T.spend.cats.req = 650; T.spend.cats.own = 120; T.spend.stepFrom = '2026-12-11'; T.spend.split.at(-2).req = 40;
    T.dataq.other7 = 3; T.dataq.otherUsd7 = 120;
    const w = await open({ state: T });
    const tiles = doc(w).getElementById('cattiles').textContent;
    assert.match(tiles, /Вимоги\$650/u);
    assert.doesNotMatch(tiles, /Інші сесії/u, 'no category of its own: those sessions are in the step categories');
    const note = doc(w).getElementById('catnote').textContent;
    assert.match(note, /день ведучого і ваші сесії — за кроками/u);
    assert.match(note, /Ваші сесії й окремі сесії поза ведучим — \$120 з /u);
    assert.match(note, /До 11 грудня день ведучого записано без кроків/u);
    assert.match(doc(w).getElementById('dqbox').textContent, /Сесії поза ведучим за 7 днів≈\$120/u);
    const old = await open({ state: STATE }); // built before the category: $0, not NaN
    assert.match(doc(old).getElementById('cattiles').textContent, /Вимоги\$0/u);
    assert.match(doc(old).getElementById('catnote').textContent, /— \$0 з .*До початку обліку за кроками/u);
    assert.match(doc(old).getElementById('dqbox').textContent, /записів owner-session немає/u);
    for (const x of [w, old]) assert.doesNotMatch(['cattiles', 'catnote', 'ssvg', 'wsvg', 'psvg'].map((id) => doc(x).getElementById(id)?.outerHTML ?? '').join(''), /undefined|NaN/u);
  });
  // owner, 2026-12-16: «хочу розуміти алокацію витрат ведучого, на що саме прийшли ці ресурси»
  it('under the tiles: what the lead’s coordination went to — by PR kind and by what woke him, «оцінка» while estimated; none in an old state', async () => {
    const T = structuredClone(STATE);
    T.spend.coord = { src: 'estimate', from: '2026-12-11', to: '2026-12-15', days: 5, usd: 388,
      kind: { dev: 135.4, req: 32, proc: 72.3, fix: 33.5, misc: 4.6, none: 110.2 },
      cause: { agent: 173.5, workflow: 0, background: 56.9, github: 90.3, merge: 9.4, owner: 42.4, platform: 15.4 },
      top: [{ pr: '#1672', cat: 'proc', usd: 5.2 }, { pr: '<img src=x onerror=alert(1)>', cat: 'dev', usd: 4 }] };
    const w = await open({ state: T });
    const fold = doc(w).getElementById('coordfold');
    assert.equal(fold.hidden, false);
    assert.match(doc(w).getElementById('coordsum').textContent, /\$388 · 11 грудня – 15 грудня оцінка/u);
    const box = doc(w).getElementById('coordbox');
    assert.match(box.textContent, /Який вид роботи він координувавРозробка\$135 · 35%Без PR\$110 · 28%Процеси\$72 · 19%/u);
    assert.match(box.textContent, /Що його будилоЗвіти агентів\$174 · 45%Події GitHub\$90 · 23%/u);
    assert.doesNotMatch(box.textContent, /Workflow/u, 'a cause with nothing is not listed');
    assert.match(box.textContent, /Оцінка: справжню ціну кожного ходу ведучого ще не записано/u);
    assert.equal(box.querySelectorAll('a[href$="/pull/1672"]').length, 1);
    assert.equal(box.querySelector('img'), null, 'only #N goes into a link');
    assert.doesNotMatch(fold.outerHTML, /undefined|NaN/u);
    T.spend.coord.src = 'record';
    const rec = await open({ state: T });
    assert.doesNotMatch(doc(rec).getElementById('coordsum').textContent, /оцінка/u);
    assert.match(doc(rec).getElementById('coordbox').textContent, /Кожен виклик моделі ведучого віднесено до ходу.*\(5 днів із записом\)/u);
    const O = structuredClone(STATE); delete O.spend.coord;
    const old = await open({ state: O }); // built before spend.coord: the block stays hidden
    assert.equal(doc(old).getElementById('coordfold').hidden, true);
  });
});

describe('owner.html: the holiday promotion and the manual reset (owner, 2026-12-22)', () => {
  const withLimit = (extra) => { const S = structuredClone(STATE); Object.assign(S.limit, extra); return S; };
  const soon = new Date(Date.parse(STATE.limit.nextReset) - 2 * DAY).toISOString();
  const promo = { active: true, name: 'Святкова акція Claude', from: soon, to: '2027-01-04T00:00:00Z', factor: 0.5, source: 'https://example.test/p', usdReal: 40, usdLimit: 20 };
  it('PRC-02 (owner, 2026-12-22): the promotion row and the reset line, without advice to reset', async () => {
    const w = await open({ state: withLimit({ promo, lastExtraReset: soon, lastExtraResetManual: true, lastExtraResetApprox: true }) });
    assert.match(doc(w).getElementById('limpromo').textContent, /акція до 4 січня 01:00 \(Мадрид\).*наполовину.*витрачено \$40, у ліміт пішло \$20/u);
    assert.match(doc(w).getElementById('limreset').textContent, /Тижневий ліміт скинуто вручну .*, час приблизний/u);
    assert.doesNotMatch(doc(w).getElementById('limit').textContent, /можете скинути|скиньте|Reset/iu);
  });
  it('PRC-02 (owner, 2026-12-22): after the promotion the row is gone', async () => {
    const w = await open({ state: withLimit({ promo: { ...promo, active: false }, lastExtraReset: null }) });
    assert.equal(doc(w).getElementById('limpromo'), null);
    assert.equal(doc(w).getElementById('limreset'), null);
  });
});

describe('owner.html: the texts around the promotion and the reset (review of #2337)', () => {
  const soon = new Date(Date.parse(STATE.limit.nextReset) - 2 * DAY).toISOString();
  const promo = { active: true, name: 'Акція', from: soon, to: '2027-01-04T00:00:00Z', factor: 0.5, source: 'https://example.test/p', usdReal: 40, usdLimit: 20 };
  const state = (limit, weekPromo) => {
    const S = structuredClone(STATE);
    Object.assign(S.limit, limit);
    if (weekPromo) S.limit.weeks.at(-1).promo = true;
    // a release whose date moved since a point older than the promotion, with nothing else changed
    const r = S.limit.forecast.find((x) => x.eta), day = (t) => new Date(t).toISOString().slice(0, 10);
    const sp = Object.fromEntries(S.limit.forecast.map((x) => [x.key, x.sp])), before = Object.fromEntries(S.limit.forecast.map((x) => [x.key, x.cumSp - x.sp]));
    S.fcHistory = [{ date: day(Date.parse(S.asOf) - 8 * DAY), rel: { [r.key]: day(Date.parse(r.eta.mid) + 7 * DAY) }, why: { sp, before, spw: S.limit.spPerWeek.mid } }];
    return S;
  };
  const text = (w, id) => doc(w).getElementById(id).textContent;
  it('PRC-02 (owner, 2026-12-22): readings of a reset week are not shown as the capacity’s source', async () => {
    const w = await open({ state: state({ snapshots: 5, capSnapshots: 3, capSkipped: 2, snapshotInCapacity: false }) });
    assert.match(text(w, 'limtiles'), /з 3 знімків ліміту; знімки тижня з достроковим скиданням не враховано/u);
    assert.match(text(w, 'limnote'), /ємність тижня стоїть на 3 знімках; .*у ємність він не входить/u);
    assert.match(text(w, 'dqbox'), /в ємність тижня не входить/u);
    assert.doesNotMatch(text(w, 'dqbox'), /На ньому — ємність/u);
  });
  it('PRC-02 (owner, 2026-12-22): «чому», the date caption and the chart caption name the promotion and the reset', async () => {
    const w = await open({ state: state({ promo, lastExtraReset: soon, lastExtraResetManual: true }, true) });
    const why = text(w, 'fchist');
    assert.match(why, /Почалася акція.*без неї дата була б пізнішою/u);
    assert.match(why, /скинуто вручну: без скидання дата була б пізнішою/u);
    assert.doesNotMatch(why, /наближає/u);
    assert.doesNotMatch(why, /майже не змінились/u);
    assert.match(why, /Під час акції тиждень вміщає більше роботи/u);
    assert.match(text(w, 'scrumbs'), /Стовпці й пунктир — справжні витрати/u);
  });
  it('PRC-02 (owner, 2026-12-22): a reset-week reading feeds the estimate and the pace only while the pace is from it', async () => {
    const limit = { snapshots: 5, capSnapshots: 3, capSkipped: 2, snapshotInCapacity: false };
    const on = await open({ state: state({ ...limit, pace: { from: 'reading', days: 1, pct: 71 } }) });
    assert.match(text(on, 'dqbox'), /З нього — оцінка використаного й темп\. Він із тижня з достроковим скиданням/u);
    const after = await open({ state: state({ ...limit, pace: { from: 'record', days: 1, pct: null } }) });
    assert.doesNotMatch(text(after, 'dqbox'), /З нього — оцінка/u);
    assert.match(text(after, 'dqbox'), /Він із тижня з достроковим скиданням, тому в ємність тижня не входить/u);
  });
  it('PRC-02 (owner, 2026-12-22): a date moved by the end of the promotion is explained by the end', async () => {
    const at = (d) => new Date(Date.parse(STATE.asOf) - d * DAY).toISOString();
    const w = await open({ state: state({ promo: null, lastPromoEnd: { from: at(12), to: at(1) } }) });
    assert.match(text(w, 'fchist'), /Акція закінчилась.*дата була б ранішою/u);
    assert.doesNotMatch(text(w, 'fchist'), /майже не змінились/u);
    const old = await open({ state: state({ promo: null, lastPromoEnd: { from: at(30), to: at(20) } }) });
    assert.doesNotMatch(text(old, 'fchist'), /Акція закінчилась/u, 'the point was computed after the end');
  });
  it('PRC-02 (owner, 2026-12-22): without a promotion and a reset the texts are as before', async () => {
    const w = await open({ state: state({ promo: null, lastExtraReset: null }) });
    assert.match(text(w, 'fchist'), /Обсяг і швидкість майже не змінились: дата перейшла через межу тижня\./u);
    assert.doesNotMatch(text(w, 'fchist'), /акці/u);
    assert.doesNotMatch(text(w, 'scrumbs'), /справжні витрати/u);
    assert.match(text(w, 'dqbox'), /На ньому — ємність тижня і весь прогноз\./u);
    assert.doesNotMatch(text(w, 'limtiles'), /достроковим/u);
  });
});

describe('the two prices of one SP and research (PRC-02, owner 2026-12-26)', () => {
  const text = (w, id) => doc(w).getElementById(id).textContent;
  const R = { from: '2026-12-01', to: '2026-12-05', usd: 1013, afterUsd: 1013, sp: 100, recorded: 2000, days: 5, pricedDays: 5, noLeadDays: 2, without: 20, with: 30.13 };
  it('shows the price without and with research and the research row marked «оцінено після роботи»', async () => {
    const w = await open({ state: { ...STATE, research: R } });
    const t = text(w, 'limtiles').replaceAll('\u00a0', ' ');
    assert.match(t, /без доданих досліджень\$20/u);
    assert.match(t, /з доданими дослідженнями\$30/u);
    assert.match(t, /Дослідження\$1 013оцінено після роботи/u);
    assert.match(t, /за 2 дн\. ведення окремо не записано/u);
  });
  it('a price that cannot be computed, and a state without research, show «немає даних»', async () => {
    const a = await open({ state: { ...STATE, research: { ...R, without: null, with: null } } });
    assert.match(text(a, 'limtiles'), /без доданих досліджень немає даних|без доданих дослідженьнемає даних/u);
    const b = await open({ state: { ...STATE, research: null } });
    assert.match(text(b, 'limtiles'), /Дослідженнянемає даних/u);
  });
  it('days without a recorded lead cost are «немає даних», not $0', async () => {
    const s = structuredClone(STATE);
    for (const d of s.spend.split) Object.assign(d, { lead: 0, noLead: true });
    s.spend.cats.lead = 0;
    const w = await open({ state: s });
    assert.match(text(w, 'cattiles'), /Ведучийнемає даних/u);
  });
});
