// Створено: 2026-12-31
// BUD-14: publishing a built base as a GitHub release and downloading it. Offline: `gh api` and `fetch` are fakes.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { download, order } from '../lib/download.mjs';
import { hashOfKey, RECORD_BYTES, sha256File, writePlaces, writeRecord } from '../lib/format.mjs';
import { publish } from '../lib/publish.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'places-release-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
let n = 0;
let out;
let release;
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

beforeEach(() => {
  out = path.join(root, `out-${++n}`);
  fs.mkdirSync(out);
  const countries = {};
  for (const cc of ['JP', 'UA', 'PL']) {
    const record = Buffer.alloc(RECORD_BYTES);
    writeRecord(record, 0, hashOfKey(cc.toLowerCase()), 1, 1);
    countries[cc] = writePlaces(path.join(out, `${cc}.places`), 'test-1', [record]);
  }
  const index = { format: 1, label: 'test-1', categories: ['other', 'groceries'], countries };
  fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify(index));
  release = { repository: 'o/r', label: 'test-1', indexSha256: sha256File(path.join(out, 'index.json')) };
});

/** A repository's releases as `gh api` answers them; `calls` records every write. */
function fakeGh({ releases = [], failUpload, digest } = {}) {
  const calls = [];
  const gh = async (args) => {
    const method = args.includes('--method') ? args[args.indexOf('--method') + 1] : 'GET';
    const url = args.find((a) => a.includes('repos/'));
    const fields = Object.fromEntries(
      args.flatMap((a, i) => (a === '-f' || a === '-F' ? [args[i + 1].split(/=(.*)/s).slice(0, 2)] : [])),
    );
    // A list comes 100 entries a page, and only the page asked for: `--paginate` can stop after the first one unsaid.
    const page = Number(/[?&]page=(\d+)/.exec(url)?.[1] ?? 1);
    const lines = (list) => list.slice((page - 1) * 100, page * 100).map((x) => JSON.stringify(x)).join('\n');
    if (method === 'GET' && url.includes('/releases?'))
      return lines(releases.map((r) => ({ id: r.id, tag_name: r.tag_name, draft: r.draft })));
    const found = releases.find((r) => url.includes(`/releases/${r.id}`));
    if (method === 'GET') return lines(found.assets);
    calls.push([method, url, fields]);
    if (method === 'DELETE') {
      for (const r of releases) r.assets = r.assets.filter((a) => !url.endsWith(`/assets/${a.id}`));
      return '';
    }
    if (method === 'PATCH') {
      found.draft = fields.draft === 'true';
      return '{}';
    }
    if (!url.includes('?name=')) {
      releases.push({ id: 7, tag_name: fields.tag_name, draft: fields.draft === 'true', assets: [] });
      return JSON.stringify({ id: 7 });
    }
    const name = url.split('?name=')[1];
    if (name === failUpload) throw new Error('connection reset');
    const bytes = fs.readFileSync(args[args.indexOf('--input') + 1]);
    const asset = { id: found.assets.length + 100, name, size: bytes.length, digest: digest ?? `sha256:${sha(bytes)}`, state: 'uploaded' };
    found.assets.push(asset);
    return JSON.stringify(asset);
  };
  return { gh, calls, releases };
}
const uploads = (calls) => calls.filter(([, url]) => url.includes('?name=')).map(([, url]) => url.split('?name=')[1]);

test('publish makes a draft, uploads every file with the licences, and only then publishes it, never as latest', async () => {
  const fake = fakeGh();
  await publish(out, { release, gh: fake.gh, log: () => {} });
  assert.deepEqual(uploads(fake.calls).sort(), ['JP.places', 'LICENSE-Apache-2.0.txt', 'NOTICE.txt', 'PL.places', 'UA.places', 'index.json']);
  const [first, last] = [fake.calls[0], fake.calls.at(-1)];
  assert.deepEqual([first[2].tag_name, first[2].draft, first[2].make_latest], ['places-test-1', 'true', 'false']);
  assert.deepEqual([last[0], last[2].draft, last[2].make_latest], ['PATCH', 'false', 'false']);
  assert.equal(fake.releases[0].draft, false);
});

test('publish reads every page of a release with more than 100 files', async () => {
  const index = JSON.parse(fs.readFileSync(path.join(out, 'index.json'), 'utf8'));
  for (let i = 0; i < 150; i++) {
    const cc = String.fromCharCode(68 + Math.floor(i / 26), 65 + (i % 26)); // DA…
    fs.copyFileSync(path.join(out, 'UA.places'), path.join(out, `${cc}.places`));
    index.countries[cc] = { ...index.countries.UA, file: `${cc}.places` };
  }
  fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify(index));
  release.indexSha256 = sha256File(path.join(out, 'index.json'));
  const fake = fakeGh();
  await publish(out, { release, gh: fake.gh, log: () => {} });
  assert.equal(fake.releases[0].draft, false);
  assert.equal(fake.releases[0].assets.length, 156);
});

test('publish names the files by their country codes, never by what index.json calls them', async () => {
  fs.writeFileSync(path.join(root, 'secret.env'), 'synthetic');
  const file = path.join(out, 'index.json');
  const index = JSON.parse(fs.readFileSync(file, 'utf8'));
  index.countries.UA.file = '../secret.env';
  fs.writeFileSync(file, JSON.stringify(index));
  release.indexSha256 = sha256File(file);
  const fake = fakeGh();
  await publish(out, { release, gh: fake.gh, log: () => {} });
  assert.deepEqual(uploads(fake.calls).filter((name) => name.includes('secret')), []);
  assert.ok(uploads(fake.calls).includes('UA.places'));
});

test('publish run again continues the draft: right files stay, a half-uploaded one is replaced', async () => {
  const fake = fakeGh({ failUpload: 'UA.places' });
  await assert.rejects(publish(out, { release, gh: fake.gh, log: () => {} }), /connection reset/);
  assert.equal(fake.releases[0].draft, true);
  const done = fake.releases[0].assets.length;
  fake.releases[0].assets[0].state = 'starter';
  const again = fakeGh({ releases: fake.releases });
  await publish(out, { release, gh: again.gh, log: () => {} });
  assert.equal(uploads(again.calls).length, 6 - done + 1);
  assert.equal(again.calls.filter(([method]) => method === 'DELETE').length, 1);
  assert.equal(again.releases[0].draft, false);
});

test('publish refuses a published label, a broken directory, a build release.json does not pin; a wrong digest stays a draft', async () => {
  const published = fakeGh({ releases: [{ id: 1, tag_name: 'places-test-1', draft: false, assets: [] }] });
  await assert.rejects(publish(out, { release, gh: published.gh, log: () => {} }), /already published/);
  assert.deepEqual(published.calls, []);
  const fake = fakeGh();
  await assert.rejects(publish(out, { release: { ...release, indexSha256: 'ab' }, gh: fake.gh, log: () => {} }), /release\.json/);
  fs.appendFileSync(path.join(out, 'UA.places'), 'x');
  await assert.rejects(publish(out, { release, gh: fake.gh, log: () => {} }), /UA\.places/);
  assert.deepEqual(fake.calls, []);
  fs.truncateSync(path.join(out, 'UA.places'), fs.statSync(path.join(out, 'JP.places')).size);
  const wrong = fakeGh({ digest: 'sha256:00' });
  await assert.rejects(publish(out, { release, gh: wrong.gh, log: () => {} }), /differs/);
  assert.equal(wrong.releases[0].draft, true);
});

/** The public release: serves the built directory; `override` replaces a file's bytes or fails it. */
function fakeFetch(override = {}) {
  const asked = [];
  const fetch = async (url, options) => {
    const name = url.split('/').at(-1);
    asked.push(name);
    assert.equal(url, `https://github.com/o/r/releases/download/places-test-1/${name}`);
    assert.equal(options.headers, undefined);
    if (override[name] instanceof Error) throw override[name];
    return new Response(override[name] ?? fs.readFileSync(path.join(out, name)));
  };
  return { fetch, asked };
}
const target = () => path.join(root, `dir-${n}`);
const plenty = () => ({ bavail: 1e9, bsize: 4096 });
const get = (fake, more) => download({ dir: target(), release, fetch: fake.fetch, log: () => {}, statfs: plenty, ...more });

test('BUD-14@main-flows AC24: download takes index.json first, then Ukraine, the EU and Britain, Switzerland, the rest', async () => {
  assert.deepEqual(order(['US', 'CH', 'JP', 'GB', 'MC', 'DE', 'UA', 'NO']), ['UA', 'DE', 'GB', 'NO', 'CH', 'MC', 'JP', 'US']);
  const fake = fakeFetch();
  await get(fake);
  assert.deepEqual(fake.asked, ['index.json', 'UA.places', 'PL.places', 'JP.places']);
  assert.deepEqual(fs.readdirSync(target()).filter((f) => f !== 'verified.json').sort(), ['JP.places', 'PL.places', 'UA.places', 'index.json']);
  const again = fakeFetch();
  await get(again);
  assert.deepEqual(again.asked, []);
});

test('BUD-14@main-flows AC24: download keeps nothing of a file that is longer or has another checksum, takes the others, and resumes next time', async () => {
  const good = fs.readFileSync(path.join(out, 'UA.places'));
  const changed = Buffer.from(good);
  changed[changed.length - 1] ^= 1;
  for (const bytes of [Buffer.concat([good, Buffer.from('x')]), changed]) {
    await assert.rejects(get(fakeFetch({ 'UA.places': bytes })), /UA\.places/);
    assert.ok(!fs.readdirSync(target()).some((f) => f.startsWith('UA')));
    assert.ok(fs.existsSync(path.join(target(), 'JP.places')));
  }
  const fake = fakeFetch();
  await get(fake);
  assert.deepEqual(fake.asked, ['UA.places']);
});

test('BUD-14@main-flows AC24: download refuses another index.json, and offline it gives up after three files in a row', async () => {
  await assert.rejects(get(fakeFetch({ 'index.json': Buffer.from('{}') })), /index\.json/);
  assert.deepEqual(fs.readdirSync(target()), []);
  const down = new Error('offline');
  const fake = fakeFetch({ 'UA.places': down, 'PL.places': down, 'JP.places': down });
  await assert.rejects(get(fake), /offline/);
  assert.equal(fake.asked.length, 4);
});

test('BUD-14: two downloads at once share no unfinished file', async () => {
  const good = fs.readFileSync(path.join(out, 'UA.places'));
  const changed = Buffer.from(good);
  changed[0] ^= 1;
  let resume;
  let halfWritten;
  const paused = new Promise((resolve) => (resume = resolve));
  const started = new Promise((resolve) => (halfWritten = resolve));
  const first = fakeFetch({
    'UA.places': (async function* () {
      yield good.subarray(0, 10);
      halfWritten();
      await paused;
      yield good.subarray(10);
    })(),
  });
  const second = fakeFetch({
    'UA.places': (async function* () {
      yield changed;
      resume();
      await new Promise((resolve) => setTimeout(resolve, 50));
    })(),
  });
  const one = get(first);
  await started;
  const two = assert.rejects(get(second), /checksum/);
  await Promise.all([one, two]);
  assert.equal(sha256File(path.join(target(), 'UA.places')), sha(good));
});

test('BUD-14: a start removes unfinished files a day old, never a newer one', async () => {
  fs.mkdirSync(target());
  const old = path.join(target(), 'PL.places.1.aa.part');
  const live = path.join(target(), 'PL.places.2.bb.part');
  for (const file of [old, live]) fs.writeFileSync(file, 'x');
  const dayAgo = new Date(Date.now() - 25 * 3600_000);
  fs.utimesSync(old, dayAgo, dayAgo);
  await get(fakeFetch());
  assert.deepEqual([fs.existsSync(old), fs.existsSync(live)], [false, true]);
});

test('BUD-14: a verified.json of null is read as nothing verified', async () => {
  fs.mkdirSync(target());
  fs.writeFileSync(path.join(target(), 'verified.json'), 'null');
  await get(fakeFetch());
  const again = fakeFetch();
  await get(again);
  assert.deepEqual(again.asked, []);
});

test('BUD-14: with less free space than the missing bytes and 2 GB nothing is downloaded, and one line says so', async () => {
  const fake = fakeFetch();
  const little = () => ({ bavail: 2e9 / 4096, bsize: 4096 });
  await assert.rejects(get(fake, { statfs: little }), (error) => /free/.test(error.message) && !error.message.includes('\n'));
  assert.deepEqual(fake.asked, ['index.json']);
  await get(fakeFetch());
  // A base that is whole needs no room.
  await get(fakeFetch(), { statfs: little });
});
