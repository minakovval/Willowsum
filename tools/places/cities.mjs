// Створено: 2026-12-31
// `node tools/places/cities.mjs <cities15000.txt> <dump date> [out]`: GeoNames cities15000 (CC BY 4.0) → the cities
// the API reads to tell where a purchase was made (tools/places/README.md «Міста»): one line per country, a city is
// [folded names joined by «|», its 0.1° cell, population in thousands].
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { shopKey } from '../../apps/api/src/modules/categorization/domain/known-shop-key.ts';
import { cellOf, COUNTRY } from './lib/format.mjs';

export const OUT = 'apps/api/src/modules/categorization/adapters/cities.json';
/** A district, a historical, abandoned or destroyed place is no city a bank prints. */
const NO_CITY = new Set(['PPLX', 'PPLH', 'PPLQ', 'PPLW']);
const LARGE = 100_000;
const LATIN_OR_CYRILLIC = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{M}\s'’.-]+$/u;
const AIRPORT = /^\p{Lu}{3,4}$/u;
/** «Nee Soon», «Soon Duc»: the DAT-05 AC6 check allows no word «soon» in what ships, so these other names are left out. */
const TEASER_WORD = /\bsoon\b/i;

export function citiesFile(dump, date) {
  const countries = new Map();
  for (const line of dump.split('\n')) {
    const [, name, ascii, others, lat, lon, , code, cc, , , , , , population] = line.split('\t');
    const cell = cellOf(Number(lat), Number(lon));
    if (population === undefined || !COUNTRY.test(cc) || NO_CITY.has(code) || cell === null) continue;
    const names = new Set([name, ascii].map(shopKey));
    if (Number(population) >= LARGE || cc === 'UA')
      for (const other of others.split(',')) {
        if (!LATIN_OR_CYRILLIC.test(other) || AIRPORT.test(other) || TEASER_WORD.test(other)) continue;
        const key = shopKey(other);
        if (key.replaceAll(' ', '').length >= 4) names.add(key);
      }
    names.delete('');
    if (names.size === 0) continue;
    if (!countries.has(cc)) countries.set(cc, []);
    countries.get(cc).push([[...names].join('|'), cell, Math.round(Number(population) / 1000)]);
  }
  const lines = [...countries.keys()].sort().map((cc) => `"${cc}":${JSON.stringify(countries.get(cc))}`);
  const source = JSON.stringify(`GeoNames cities15000, ${date} (CC BY 4.0)`);
  return `{"source":${source},"countries":{\n${lines.join(',\n')}\n}}\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dump, date, out = OUT] = process.argv.slice(2);
  if (!dump || !/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) {
    console.error('usage: node tools/places/cities.mjs <cities15000.txt> <dump date YYYY-MM-DD> [out]');
    process.exit(2);
  }
  fs.writeFileSync(out, citiesFile(fs.readFileSync(dump, 'utf8'), date));
}
