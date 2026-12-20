// Створено: 2026-12-20 · Оновлено: 2026-12-20
// CICD-08@cloud FR 2: перевірка рядків журналу сервера, які власник передає агентові. Лише синтетичні шаблони;
// знахідка = у рядку, схоже, є персональні дані, і рядок передавати не можна. Це страховка, а не гарантія:
// остаточно рядок читає власник перед передачею (docs/ops/agent-access.md).
const PATTERNS = [
  ['email', /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/],
  ['iban', /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){3,7}(?:[ ]?[A-Z0-9]{1,4})?\b/],
  ['card', /\b(?:\d[ -]?){13,19}\b/],
  ['phone', /(?<!\w)\+\d[\d ()-]{8,}\d\b/],
  ['bearer', /\bBearer\s+[A-Za-z0-9._~+/-]{16,}/i],
  ['secret-assignment', /\b(?:password|passwd|secret|token|api[_-]?key)\s*[=:]\s*\S{6,}/i],
  ['private-key', /-----BEGIN [A-Z ]*PRIVATE KEY-----|AGE-SECRET-KEY-1\S+/],
  ['ip-address', /\b(?:\d{1,3}\.){3}\d{1,3}\b/],
];

/** @param {string} text @returns {{line:number,kind:string}[]} */
export function personalDataIn(text) {
  const out = [];
  String(text).split(/\r?\n/).forEach((line, i) => {
    for (const [kind, re] of PATTERNS) if (re.test(line)) out.push({ line: i + 1, kind });
  });
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const fs = await import('node:fs');
  const text = fs.readFileSync(process.argv[2] ?? 0, 'utf8');
  const found = personalDataIn(text);
  for (const f of found) console.error(`рядок ${f.line}: схоже на ${f.kind}; не передавати агентові`);
  process.exit(found.length ? 1 : 0);
}
