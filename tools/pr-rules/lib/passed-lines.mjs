// Створено: 2026-12-20 · Оновлено: 2026-12-20
// CICD-08@cloud FR 2: перевірка рядків журналу сервера, які власник передає агентові. Лише синтетичні шаблони;
// знахідка = у рядку, схоже, є персональні дані чи секрет, і рядок передавати не можна. Це страховка, а не гарантія:
// остаточно рядок читає власник перед передачею (docs/ops/agent-access.md). Хибна знахідка безпечніша за пропуск.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

// Довші рядки не перевіряються шаблонами (час перевірки росте квадратично), а відхиляються: власник бере коротший відрізок.
export const MAX_LINE = 4096;

const PATTERNS = [
  ['email', /[\p{L}\p{N}._%+-]+(?:@|%40)[\p{L}\p{N}.-]+\.\p{L}{2,}/iu],
  ['iban', /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){3,7}(?:[ ]?[A-Z0-9]{1,4})?\b/i],
  ['card', /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/],
  ['phone', /(?<!\w)\+\d[\d ()-]{8,}\d\b/],
  ['phone', /(?<![\w.:/-])(?:\+?38)?\(?0\d{2}\)?[ -]?\d{3}[ -]?\d{2}[ -]?\d{2}(?![\w.:-])/],
  ['bearer', /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/i],
  ['jwt', /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/],
  ['provider-token', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|re_[A-Za-z0-9_]{16,}|sk_(?:live|test)_\w{16,}|xox[abp]-[\w-]{10,}|AKIA[0-9A-Z]{16})/],
  ['secret-assignment', /(?:password|passwd|pwd|secret|token|api[_-]?key|session|cookie)["']?\s*[=:]\s*["']?[^\s"',}]{6,}/i],
  ['url-credentials', /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i],
  ['private-key', /-----BEGIN [A-Z ]*PRIVATE KEY-----|AGE-SECRET-KEY-1\S+/],
  ['personal-field', /["']?\b(?:name|first_?name|last_?name|full_?name|surname|display_?name|e-?mail|phone|tel|mobile|iban|address|birth_?date|dob|tax_?id|passport)["']?\s*[=:]\s*["']?[^\s"',}{\]]/i],
  ['ip-address', /\b(?:\d{1,3}\.){3}\d{1,3}\b/],
  ['ip-address', /\b(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}\b|\b(?:[0-9a-f]{1,4}:){1,6}:(?:[0-9a-f]{1,4})?(?![\w:])/i],
];

/** @param {string} text @returns {{line:number,kind:string}[]} */
export function personalDataIn(text) {
  const out = [];
  String(text).split(/\r\n|\r|\n/).forEach((line, i) => {
    if (line.length > MAX_LINE) return void out.push({ line: i + 1, kind: 'line-too-long' });
    const seen = new Set();
    for (const [kind, re] of PATTERNS) if (!seen.has(kind) && re.test(line)) { seen.add(kind); out.push({ line: i + 1, kind }); }
  });
  return out;
}

/** CLI: exit 1 when anything is found, 0 only after an actual check. */
export function main(argv = process.argv) {
  const text = fs.readFileSync(argv[2] ?? 0, 'utf8');
  const found = personalDataIn(text);
  for (const f of found) console.error(`рядок ${f.line}: схоже на ${f.kind}; не передавати агентові`);
  return found.length ? 1 : 0;
}

// Порівнюємо справжні шляхи, а не рядки URL: пробіли, кирилиця, симлінки і Windows не мають мовчки вимикати перевірку.
if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  process.exitCode = main();
}

