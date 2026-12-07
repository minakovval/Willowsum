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

async function open({ visit = null, range = null } = {}) {
  const errors = [], vc = new VirtualConsole();
  vc.on('jsdomError', (e) => { if (!/Not implemented: Window's scrollTo/u.test(e.message)) errors.push(e.message); });
  const dom = new JSDOM(PAGE, { runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://owner.example/', virtualConsole: vc,
    beforeParse(w) {
      if (visit) w.localStorage.setItem('willowsum-dash-visit', JSON.stringify({ seen: visit }));
      if (range) w.localStorage.setItem('willowsum-dash-visit-range', range);
      const RealDate = w.Date;
      w.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [NOW])); } static now() { return NOW; } };
      w.Element.prototype.scrollIntoView = () => {};
      w.fetch = async (url) => { if (url === 'state.json') return { ok: true, json: async () => structuredClone(STATE) }; throw new Error(`unexpected fetch ${url}`); };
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
