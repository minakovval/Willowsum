/**
 * The month names a date can be printed with (IMP-06@main-flows FR 1): English, full and short, and Ukrainian —
 * nominative, genitive and short («бер.»). Keys are lower case, without the closing dot.
 */
const NAMES: readonly (readonly string[])[] = [
  ["january", "jan", "січень", "січня", "січ"],
  ["february", "feb", "лютий", "лютого", "лют"],
  ["march", "mar", "березень", "березня", "бер"],
  ["april", "apr", "квітень", "квітня", "квіт", "кві"],
  ["may", "травень", "травня", "трав", "тра"],
  ["june", "jun", "червень", "червня", "черв", "чер"],
  ["july", "jul", "липень", "липня", "лип"],
  ["august", "aug", "серпень", "серпня", "серп", "сер"],
  ["september", "sep", "sept", "вересень", "вересня", "вер"],
  ["october", "oct", "жовтень", "жовтня", "жовт", "жов"],
  ["november", "nov", "листопад", "листопада", "лист", "лис"],
  ["december", "dec", "грудень", "грудня", "груд", "гру"],
];

const MONTHS: ReadonlyMap<string, number> = new Map(
  NAMES.flatMap((names, i) => names.map((name) => [name, i + 1] as const)),
);

/** The month (1–12) a word names, or null. */
export function monthNumber(word: string): number | null {
  return MONTHS.get(word.toLowerCase()) ?? null;
}
