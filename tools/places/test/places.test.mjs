// Створено: 2026-12-31
// BUD-14: the base of places (tools/places). Offline: raw rows are written here as DuckDB writes them.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { shopKey } from '../../../apps/api/src/modules/categorization/domain/known-shop-key.ts';
import { build, rawInputs, report } from '../lib/build.mjs';
import { CODES, codeOfType, readCategories } from '../lib/categories.mjs';
import { cellOf, checkDirectory, fileOf, findInFile, hashOfKey, header, HEADER_BYTES, RECORD_BYTES } from '../lib/format.mjs';
import { extract, extractSql } from '../lib/sources.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'places-test-'));
const work = path.join(root, 'work');
const out = path.join(root, 'out');
const code = (key) => CODES.indexOf(key);
const find = (cc, name) => findInFile(path.join(out, fileOf(cc)), hashOfKey(shopKey(name)));
let built;

function raw(source, cc, rows) {
  const dir = path.join(work, 'raw', source, `cc=${cc}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'data_0.csv.gz'), gzipSync(rows.map((row) => `${row.join('\t')}\n`).join('')));
}

before(async () => {
  raw('overture', 'UA', [
    ['Сільпо', 'convenience_store', 50.45, 30.52],
    ['АТБ-Маркет', 'food_and_beverage_store', 50.45, 30.52],
    ['H & M', 'fashion_and_apparel_store', 50.45, 30.52],
    ['Ромашка', 'pharmacy_and_drug_store', 50.45, 30.52],
    ['Lost', 'bar', '', ''],
    ['Far', 'bar', 95, 30],
    ['!!!', 'bar', 50, 30],
    ['x'.repeat(5000), 'bar', 50, 30],
    ['Odd', 'a_type_of_tomorrow', 50.45, 30.52],
  ]);
  raw('foursquare', 'UA', [
    ['сільпо', 'Retail > Convenience Store', 50.4501, 30.5201],
    ['Ромашка', 'Retail > Flower Store', 50.45, 30.52],
    ['Сільпо', 'Retail > Convenience Store', 49.84, 24.03],
    ['Відділення', '', 50.45, 30.52],
  ]);
  raw('foursquare', 'MC', Array.from({ length: 500 }, (_, i) => [`Shop ${i}`, 'Retail', 43.73, 7.42]));
  built = await build({ outDir: out, workDir: work, skipExtract: true, workers: 2, label: 'test-1' });
});
after(() => fs.rmSync(root, { recursive: true, force: true }));

test('a record is the hash of the name folded by shopKey, the cell and the category', () => {
  const sha = createHash('sha256').update('h&m').digest().subarray(0, 8);
  assert.equal(shopKey('H & M'), 'h&m');
  assert.deepEqual(hashOfKey('h&m'), sha);
  const cell = 1404 * 3600 + 2105;
  assert.equal(cellOf(50.45, 30.52), cell);
  assert.deepEqual(find('UA', 'h&m'), [{ cell, category: code('clothing') }]);
  assert.deepEqual(find('UA', 'АТБ Маркет'), [{ cell, category: code('groceries') }]);
  assert.deepEqual(find('UA', 'nowhere'), []);
  assert.deepEqual([cellOf(-90, -180), cellOf(90, 180), cellOf(91, 0), cellOf(NaN, 0)], [0, 1800 * 3600 - 1, null, null]);
});

test('duplicates of both sources are one record, other places of a name stay apart', () => {
  const found = find('UA', 'Сільпо');
  assert.equal(found.length, 2);
  assert.ok(found[0].cell < found[1].cell);
});

test('one name and cell with different categories stays as several records', () => {
  assert.deepEqual(
    find('UA', 'Ромашка').map((r) => r.category),
    [code('gifts'), code('pharmacy')].sort((a, b) => a - b),
  );
});

test('rows that cannot be used are counted; a type nobody mapped is other and is reported', () => {
  const { stats } = built.results.find((r) => r.cc === 'UA');
  assert.deepEqual(
    [stats.read, stats.noName, stats.longName, stats.noPoint, stats.noType],
    [13, 1, 1, 2, 1],
  );
  assert.deepEqual(stats.unmapped, { 'overture: a_type_of_tomorrow': 1 });
  assert.deepEqual(find('UA', 'Odd').map((r) => r.category), [0]);
  assert.match(report(built), /unmapped types: 1 rows[^\n]*\n {2}1\toverture: a_type_of_tomorrow/);
});

test('a built directory is whole, sorted, and index.json says what is in it', () => {
  assert.deepEqual(checkDirectory(out), []);
  const { countries, categories, label, sources } = built.index;
  assert.deepEqual(Object.keys(countries), ['MC', 'UA']);
  assert.equal(countries.MC.rows, 500);
  assert.equal(countries.MC.bytes, HEADER_BYTES + 500 * RECORD_BYTES);
  assert.equal(label, 'test-1');
  assert.deepEqual(categories, CODES);
  assert.deepEqual(sources.map((s) => s.licence), ['CDLA-Permissive-2.0', 'Apache-2.0']);
});

test('check finds a changed byte, records out of order, a cut file and a stray one', () => {
  const copy = path.join(root, 'bad');
  const file = path.join(copy, 'MC.places');
  const broken = (change) => {
    fs.cpSync(out, copy, { recursive: true, force: true });
    const bytes = fs.readFileSync(file);
    fs.writeFileSync(file, change(bytes));
    return checkDirectory(copy).join();
  };
  assert.match(broken((b) => ((b[b.length - 1] ^= 1), b)), /MC\.places: checksum/);
  assert.match(broken((b) => b.subarray(0, -1)), /MC\.places: size/);
  // With a matching checksum the order is what is left to find it.
  const swapped = broken((b) => {
    const first = Buffer.from(b.subarray(HEADER_BYTES, HEADER_BYTES + RECORD_BYTES));
    b.copyWithin(HEADER_BYTES, HEADER_BYTES + RECORD_BYTES, HEADER_BYTES + 2 * RECORD_BYTES);
    first.copy(b, HEADER_BYTES + RECORD_BYTES);
    const index = JSON.parse(fs.readFileSync(path.join(copy, 'index.json')));
    index.countries.MC.sha256 = createHash('sha256').update(b).digest('hex');
    fs.writeFileSync(path.join(copy, 'index.json'), JSON.stringify(index));
    return b;
  });
  assert.match(swapped, /MC\.places: records out of order/);
  fs.writeFileSync(path.join(copy, 'XX.places'), header('test-1', 0));
  assert.match(checkDirectory(copy).join(), /XX\.places: not in index\.json/);
});

test('a country code is two letters before it names a file or enters SQL', () => {
  for (const bad of ['..', 'ua', 'UKR', '../etc', "U'"]) assert.throws(() => fileOf(bad), /country code/);
  const dir = path.join(root, 'evil');
  for (const source of ['overture', 'foursquare']) fs.mkdirSync(path.join(dir, source, 'cc=..'), { recursive: true });
  assert.throws(() => rawInputs(dir), /not a country/);
  const options = { rawDir: '/w/raw', tempDir: '/w/tmp' };
  assert.throws(() => extractSql('overture', { ...options, countries: ["UA') --"] }), /two-letter/);
  assert.throws(() => extractSql('overture', { ...options, rawDir: "/w'" }), /quote/);
  assert.throws(() => extractSql('overture', { ...options, memory: "5GB'" }), /--memory/);
  const sql = extractSql('foursquare', { ...options, countries: ['UA'] });
  assert.match(sql, /WHERE cc IN \('UA'\)/);
  assert.match(sql, /ELSE 'ZZ' END/);
  assert.match(sql, /date_closed IS NULL/);
  assert.match(extractSql('overture', options), /confidence >= 0\.5/);
});

test('types of both sources map to the keys of the directory of known shops', () => {
  const { overture, foursquare } = readCategories();
  const of = (map, type) => CODES[codeOfType(map, type)];
  assert.equal(of(overture, 'pharmacy_and_drug_store'), 'pharmacy');
  for (const type of ['department_store', 'shopping_mall', 'market', 'superstore']) assert.equal(of(overture, type), 'other');
  assert.equal(of(foursquare, 'Retail > Food and Beverage Retail > Supermarket'), 'groceries');
  assert.equal(of(foursquare, 'Retail > Drugstore'), 'household-supplies');
  assert.equal(of(foursquare, 'Retail > Department Store'), 'other');
  assert.equal(of(foursquare, 'Dining and Drinking > Restaurant > A new one'), 'cafes');
  assert.equal(of(foursquare, 'Dining and Drinking > Winery'), 'other');
  assert.equal(codeOfType(foursquare, 'Retail > A new store'), null);
  assert.throws(() => readCategories({ x: { nothing: ['a'] } }), /unknown category/);
  assert.throws(() => readCategories({ x: { other: ['a'], fuel: ['a'] } }), /twice/);
});

test('a name of 300 characters is kept, one of 301 is left out', async () => {
  const dir = path.join(root, 'long');
  for (const source of ['overture', 'foursquare']) fs.mkdirSync(path.join(dir, 'raw', source), { recursive: true });
  const file = path.join(dir, 'raw', 'overture', 'cc=UA');
  fs.mkdirSync(file);
  fs.writeFileSync(path.join(file, 'a.csv'), `${'a'.repeat(300)}\tbar\t50\t30\n${'b'.repeat(301)}\tbar\t50\t30\n`);
  const { index, results } = await build({ outDir: path.join(dir, 'out'), workDir: dir, skipExtract: true, label: 't' });
  assert.equal(index.countries.UA.rows, 1);
  assert.equal(results[0].stats.longName, 1);
});

test('the first, the middle and the last record of a file are found, an absent name is not', () => {
  const bytes = fs.readFileSync(path.join(out, 'MC.places'));
  const names = new Map(Array.from({ length: 500 }, (_, i) => [hashOfKey(shopKey(`Shop ${i}`)).toString('hex'), `Shop ${i}`]));
  for (const row of [0, 250, 499]) {
    const at = HEADER_BYTES + row * RECORD_BYTES;
    assert.equal(find('MC', names.get(bytes.subarray(at, at + 8).toString('hex'))).length, 1);
  }
  assert.deepEqual(find('MC', 'Shop 500'), []);
});

test('--countries builds only those; a bad or absent code leaves the earlier build as it was', async () => {
  const outDir = path.join(root, 'some');
  const options = { outDir, workDir: work, skipExtract: true, label: 't' };
  const { index } = await build({ ...options, countries: ['MC'] });
  assert.deepEqual(Object.keys(index.countries), ['MC']);
  await assert.rejects(build({ ...options, countries: ['mc'] }), /two-letter/);
  await assert.rejects(build({ ...options, countries: ['MC', 'FR'] }), /no rows of FR/);
  await assert.rejects(build({ ...options, workDir: path.join(root, 'empty') }), /no raw rows/);
  assert.deepEqual(checkDirectory(outDir), []);
});

test('DuckDB gets only the variables it needs, reads no ~/.duckdbrc and keeps no secrets on disk', () => {
  const fake = path.join(root, 'duckdb.sh');
  const seen = path.join(root, 'env.txt');
  fs.writeFileSync(fake, `#!/bin/sh\ncat > '${seen}.sql'\necho "$@" > '${seen}.args'\nenv > '${seen}'\n`, { mode: 0o755 });
  const set = { AWS_SECRET_ACCESS_KEY: 'synthetic', GH_TOKEN: 'synthetic', HTTPS_PROXY: 'http://proxy.invalid:1' };
  const before = Object.fromEntries(Object.keys(set).map((name) => [name, process.env[name]]));
  Object.assign(process.env, set);
  try {
    extract('overture', { duckdb: fake, rawDir: path.join(root, 'env'), tempDir: path.join(root, 'env-tmp') });
  } finally {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  const env = fs.readFileSync(seen, 'utf8');
  assert.doesNotMatch(env, /^(AWS_|GH_)/m);
  assert.match(env, /^HTTPS_PROXY=http:\/\/proxy\.invalid:1$/m);
  assert.match(env, /^PATH=/m);
  assert.match(fs.readFileSync(`${seen}.args`, 'utf8'), /-init \/dev\/null/);
  assert.match(fs.readFileSync(`${seen}.sql`, 'utf8'), /^SET allow_persistent_secrets = false;\n/);
});

test('bakeries and the other finer types keep their product category', () => {
  const { overture, foursquare } = readCategories();
  const of = (map, type) => CODES[codeOfType(map, type)];
  const sql = extractSql('overture', { rawDir: '/w/raw', tempDir: '/w/tmp' });
  assert.match(sql, /taxonomy\.primary IN \('bakery'[^)]*\) THEN taxonomy\.primary ELSE basic_category END/);
  for (const type of sql.match(/primary IN \(([^)]*)\)/)[1].match(/\w+/g)) assert.notEqual(codeOfType(overture, type), null, type);
  assert.equal(of(overture, 'bakery'), 'groceries');
  assert.equal(of(foursquare, 'Dining and Drinking > Bakery'), 'groceries');
  assert.equal(of(overture, 'eyewear_store'), 'healthcare');
});
