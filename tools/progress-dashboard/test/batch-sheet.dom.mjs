// B2 (docs/plans/release-ui-base.md): the batch review sheet of the owner's page. Imported by owner-escape.dom.mjs (jsdom is
// a dev dependency of the root, so this file is not a *.test.mjs). Synthetic data only.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';

const HERE = dirname(fileURLToPath(import.meta.url));
const PAGE = readFileSync(join(HERE, '..', 'owner.html'), 'utf8');
const BASE = JSON.parse(readFileSync(join(HERE, 'fixtures', 'state-probe.json'), 'utf8'));
const RAW = 'https://raw.githubusercontent.com/owner/repo/';
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

async function open(batch, answers = []) {
  const errors = [], opened = [], vc = new VirtualConsole();
  vc.on('jsdomError', (e) => { if (!/Not implemented: Window's scrollTo/u.test(e.message)) errors.push(e.message); });
  const state = { ...structuredClone(BASE), batch, answers };
  const dom = new JSDOM(PAGE, { runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://owner.example/', virtualConsole: vc,
    beforeParse(w) {
      w.setInterval = () => 0;
      w.Element.prototype.scrollIntoView = () => {};
      w.open = (u) => { opened.push(new URL(u)); };
      w.fetch = async (url) => { if (url === 'state.json') return { ok: true, json: async () => structuredClone(state) }; throw new Error(`unexpected fetch ${url}`); };
    } });
  await tick(30);
  return { doc: dom.window.document, errors, opened };
}
const item = (id, o = {}) => ({ id, title: `Пункт ${id}`, kind: 'компоновка екрана', board: `design/canvas-proposals/2026-12-11/${id}.dc.html`, status: 'не почато', link: null, open: true,
  before: `${RAW}approved/${id}.png`, after: `${RAW}main/${id}.png`, ...o });
const sheet = (items) => ({ batch: '2026-12-11', counts: { items: items.length, open: items.length, rules: 0, rulesNotUpdated: 0 }, items });
const body = (u) => u.searchParams.get('body');

describe('B2: the batch review sheet on the owner page', () => {
  it('B2 DoD: every register item shows its snapshots before and after, and an «ОК» and a «дефект» button', async () => {
    const { doc, errors } = await open(sheet([item('A'), item('B')]));
    assert.deepEqual(errors, []);
    const cards = [...doc.querySelectorAll('#batchbox .bitem')];
    assert.equal(cards.length, 2);
    assert.deepEqual([...cards[0].querySelectorAll('img')].map((i) => i.src), [`${RAW}approved/A.png`, `${RAW}main/A.png`]);
    assert.deepEqual([...cards[0].querySelectorAll('a[data-v]')].map((a) => a.dataset.v), ['ok', 'defect']);
    assert.match(doc.getElementById('batchwhen').textContent, /2 з 2/u);
  });
  it('B2 DoD: «ОК» sends an owner-answer issue keyed by the batch and the item', async () => {
    const { doc, opened } = await open(sheet([item('A')]));
    doc.querySelector('a[data-v=ok]').click();
    assert.equal(opened.length, 1);
    assert.equal(opened[0].searchParams.get('labels'), 'owner-answer');
    assert.match(body(opened[0]), /<!-- owner-key: batch:2026-12-11:A -->/u);
    assert.match(body(opened[0]), /\*\*Відповідь:\*\* ОК/u);
  });
  it('B2 DoD: «дефект» needs a comment and names the item, its board and its snapshots', async () => {
    const { doc, opened } = await open(sheet([item('A')]));
    doc.querySelector('a[data-v=defect]').click();
    assert.equal(opened.length, 0, 'no comment, no issue');
    assert.match(doc.querySelector('.bitem .bmsg').textContent, /коментарі/u);
    doc.querySelector('.bitem textarea').value = 'Кнопка зсунута';
    doc.querySelector('a[data-v=defect]').click();
    const b = body(opened[0]);
    assert.match(b, /пункт A/u);
    assert.match(b, /design\/canvas-proposals\/2026-12-11\/A\.dc\.html/u);
    assert.ok(b.includes(`${RAW}approved/A.png`) && b.includes(`${RAW}main/A.png`));
    assert.match(b, /Кнопка зсунута/u);
  });
  it('B2 EC: an empty register says so and shows no buttons', async () => {
    const { doc, errors } = await open(sheet([]));
    assert.deepEqual(errors, []);
    assert.match(doc.getElementById('batchbox').textContent, /порожній/u);
    assert.equal(doc.querySelectorAll('a[data-v]').length, 0);
  });
  it('B2 EC: a missing batch (no register) does not break the page', async () => {
    const { doc, errors } = await open(null);
    assert.deepEqual(errors, []);
    assert.match(doc.getElementById('batchwhen').textContent, /немає партії/u);
  });
  it('B2 EC: an item without a board or snapshots is still reviewable and says «без дошки»', async () => {
    const { doc, opened } = await open(sheet([item('X', { board: null, before: null, after: null })]));
    const card = doc.querySelector('.bitem');
    assert.equal(card.querySelectorAll('img').length, 0);
    assert.match(card.textContent, /без дошки/u);
    card.querySelector('a[data-v=ok]').click();
    assert.equal(opened.length, 1);
    assert.ok(!body(opened[0]).includes('**Дошка:**'));
  });
  it('B2: an item the owner already answered is marked «надіслано»', async () => {
    const answers = [{ n: 1, title: 't', state: 'open', created: '2026-12-05T10:00:00Z', closed: null, comments: 0, keys: ['batch:2026-12-11:A'], by: 'minakovval', app: false }];
    const { doc } = await open(sheet([item('A'), item('B')]), answers);
    const cards = [...doc.querySelectorAll('.bitem')];
    assert.match(cards[0].textContent, /надіслано/u);
    assert.doesNotMatch(cards[1].textContent, /надіслано/u);
    assert.match(doc.getElementById('batchwhen').textContent, /1 з 2/u);
  });
  it('B2 (untrusted input): a hostile title and a foreign snapshot address add no element and no image', async () => {
    const evil = item('E', { title: '<img src=x data-pwn>', before: 'https://evil.example/a.png', after: `${RAW}main/"><i data-pwn>.png` });
    const { doc } = await open(sheet([evil]));
    assert.equal(doc.querySelectorAll('[data-pwn]').length, 0);
    assert.equal(doc.querySelectorAll('.bitem img').length, 0);
    assert.ok(doc.querySelector('.bitem h3').textContent.includes('<img src=x data-pwn>'));
  });
  it('B2 (owner, 2026-12-12): the sheet is folded while no item has a snapshot and says why', async () => {
    const { doc, errors } = await open(sheet([item('A1', { before: null, after: null }), item('A2', { before: null, after: null })]));
    assert.deepEqual(errors, []);
    assert.equal(doc.getElementById('batchfold').open, false);
    assert.match(doc.getElementById('batchwhen').textContent, /знімків до\/після ще немає/u);
    assert.equal(doc.querySelectorAll('.bitem').length, 2);
  });
  it('B2 (owner, 2026-12-12): the sheet opens once an item has a snapshot', async () => {
    const { doc } = await open(sheet([item('A1', { before: null, after: null }), item('A2')]));
    assert.equal(doc.getElementById('batchfold').open, true);
    assert.doesNotMatch(doc.getElementById('batchwhen').textContent, /знімків/u);
  });
  it('B2 (owner, 2026-12-12): a sheet the owner opened stays open after «ОК» and the redraw that follows', async () => {
    const { doc, opened } = await open(sheet([item('A1', { before: null, after: null }), item('A2', { before: null, after: null })]));
    const fold = doc.getElementById('batchfold');
    assert.equal(fold.open, false);
    fold.open = true;
    doc.querySelector('a[data-v=ok]').click();
    assert.equal(opened.length, 1);
    doc.defaultView.reBatch();
    assert.equal(fold.open, true, 'the redraw keeps the owner’s choice');
    assert.equal(doc.querySelectorAll('.bitem').length, 2);
  });
});
