// Створено: 2026-12-31
import assert from 'node:assert/strict';
import test from 'node:test';
import { citiesFile } from '../cities.mjs';
import { cellOf } from '../lib/format.mjs';

const row = ({ name, ascii = name, alt = '', lat = 10, lon = 20, code = 'PPL', cc = 'ES', pop = 20000 }) =>
  ['1', name, ascii, alt, lat, lon, 'P', code, cc, '', '', '', '', '', pop, '', '', '', ''].join('\t');
const cities = (rows) => JSON.parse(citiesFile(rows.join('\n'), '2026-12-31'));

test('BUD-14@main-flows AC25: a city is its folded names, its cell and its rounded population, one line per country', () => {
  const text = citiesFile([row({ name: 'San José', ascii: 'San Jose', lat: 9.93, lon: -84.08, cc: 'CR', pop: 335007 }), row({ name: 'Elche', pop: 230224 })].join('\n'), '2026-12-31');
  const out = JSON.parse(text);
  assert.equal(out.source, 'GeoNames cities15000, 2026-12-31 (CC BY 4.0)');
  assert.deepEqual(Object.keys(out.countries), ['CR', 'ES']);
  assert.deepEqual(out.countries.CR, [['san jose', cellOf(9.93, -84.08), 335]]);
  assert.equal(text.split('\n').filter((line) => /^"[A-Z]{2}":/.test(line)).length, 2);
});

test('BUD-14@main-flows AC25: other names only of a large or a Ukrainian city, Latin or Cyrillic, four letters or more, no airport codes', () => {
  const alt = 'MADR,Mad,Madrit,Мадрид,マドリード,SVQX';
  const big = cities([row({ name: 'Madrid', alt, pop: 3000000 })]).countries.ES[0][0];
  assert.deepEqual(big.split('|'), ['madrid', 'madrit', 'мадрид']);
  assert.equal(cities([row({ name: 'Madrid', alt, pop: 99999 })]).countries.ES[0][0], 'madrid');
  assert.equal(cities([row({ name: 'Uman', alt: 'Умань', cc: 'UA', pop: 16000 })]).countries.UA[0][0], 'uman|умань');
});

test('BUD-14: another name with the word «soon» is left out (DAT-05 AC6), one that only holds its letters stays', () => {
  const out = cities([row({ name: 'Yishun', alt: 'Nee Soon,Yi Shun,Soonwald', cc: 'SG', pop: 200000 })]);
  assert.equal(out.countries.SG[0][0], 'yishun|yi shun|soonwald');
});

test('BUD-14@main-flows AC25: a district, a historical or an abandoned place is no city', () => {
  const rows = ['PPLX', 'PPLH', 'PPLQ', 'PPLW'].map((code) => row({ name: `Centro ${code}`, code }));
  assert.deepEqual(cities(rows).countries, {});
});
