// Trim a real state.json into a small fixture without real text: arrays to 3 items, free text to «Текст N».
// Usage: node tools/progress-dashboard/test/mkfix.mjs <state.json> <out.json>. Not a test; see ../README.md §7.2.
import { readFileSync, writeFileSync } from 'node:fs';
const s = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const DATE = /^\d{4}-\d\d-\d\d/u, ID = /^[a-z][a-z0-9-]{0,15}$/u, NUM = /^[\d\s.,%+−–-]*$/u;
let n = 0;
const CODE = /^[A-ZА-ЯІЇЄҐ]{1,4}-?\d+[a-z]?$/u, FILE = /^[\w.-]+\.md$/u;
const walk = (v, k) => {
  if (Array.isArray(v)) return v.slice(0, 3).map((x) => walk(x, k));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([kk, x]) => [kk, walk(x, kk)]));
  if (typeof v !== 'string') return v;
  if (k === 'repo') return 'owner/repo';
  if (k === 'sha') return '0123456789abcdef0123456789abcdef01234567';
  if (DATE.test(v) || ID.test(v) || NUM.test(v) || CODE.test(v) || FILE.test(v)) return v;
  n++;
  // keep the shape the page parses: a number at the start, «#123», question ids like Р-3
  const lead = v.match(/^[^\p{L}]*\d+/u)?.[0] ?? '';
  return `${lead}${lead ? ' ' : ''}Текст ${n}`;
};
const out = walk(s);
writeFileSync(process.argv[3], `{\n${Object.entries(out).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n')}\n}\n`);
console.log('strings neutralised:', n);
