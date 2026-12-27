// Looking a printed word up in the direction dictionary (ENG-03 FR 3, FR 5). What is found only suggests a side.
import type { TextAllowed } from "../numbers/parse.ts";
import { DIRECTION_MARKS, DIRECTION_WORDS } from "../table/figure-words.ts";
import { addedWords, wordHint } from "../words/hints.ts";

/** `in`: money comes to the holder; `out`: it leaves. */
export type Side = "in" | "out";
export type WordSide = Side | "neutral";

const entries = (words: Partial<Record<WordSide, readonly string[]>>): [string, WordSide][] =>
  Object.entries(words).flatMap(([side, list]) =>
    list.map((word): [string, WordSide] => [word, side as WordSide]),
  );

// Of the added words only a neutral one may stand beside a number: it only makes the row asked.
const MARKS: ReadonlyMap<string, WordSide> = new Map([
  ...entries(DIRECTION_MARKS),
  ...entries({ neutral: addedWords("neutral") }),
]);
/** The words a header is searched for; a header that has none of them is looked up in the header dictionaries. */
const HEADER_SIDES: ReadonlyMap<string, WordSide> = new Map([...entries(DIRECTION_WORDS), ...MARKS]);
/**
 * «DB», the debit of a bank beside its «CR»: read in a cell only. In a header it is too short to name a side, and in a
 * number format it may be anything (ENG-13 edge case 7).
 */
const CELL_MARKS: readonly [string, WordSide][] = [["db", "out"]];
const BESIDE: ReadonlyMap<string, WordSide> = new Map([...MARKS, ...CELL_MARKS]);
const WORDS: ReadonlyMap<string, WordSide> = new Map([
  ...entries({ in: addedWords("in"), out: addedWords("out") }),
  ...HEADER_SIDES,
  ...CELL_MARKS,
]);

/** The direction words without any addition. */
const OWN_WORDS: ReadonlySet<string> = new Set(
  [...entries(DIRECTION_WORDS), ...entries(DIRECTION_MARKS), ...CELL_MARKS].map(([word]) => word),
);

const plain = (text: string): string => text.trim().toLowerCase();

/** The side a whole mark or word suggests, or null for any other text: no part of a longer text counts. */
export const sideOfWord = (text: string): WordSide | null => WORDS.get(plain(text)) ?? null;

/** Marks that say a side only in a column beside a balance: «OD» is an account overdrawn. Elsewhere they are too short. */
const BALANCE_MARKS: ReadonlyMap<string, Side> = new Map([
  ["od", "out"],
  ["o/d", "out"],
  ["d", "out"],
  ["c", "in"],
]);

/** `sideOfWord` of a mark in a column beside a balance: also the shortest ones and those with a point («DR.»). */
export function sideOfBalanceMark(text: string): WordSide | null {
  const mark = plain(text).replaceAll(".", "");
  return sideOfWord(text) ?? sideOfWord(mark) ?? BALANCE_MARKS.get(mark) ?? null;
}

/** Whether `sideOfWord` knows the text without the added words. */
export const isOwnDirectionWord = (text: string): boolean => OWN_WORDS.has(plain(text));

/** A word of a number format stands beside a number, so only the words from before the additions, and a neutral one. */
export const standsInFormat = (text: string): boolean => HEADER_SIDES.has(plain(text));

/** For `parseNumber`: only a whole direction mark may stand beside the number, so «EUR.50» never reads as 50. */
export const allowsDirectionMark: TextAllowed = (text) => BESIDE.has(plain(text));

/** The direction words a header holds. */
function sidesInHeader(header: string): ReadonlySet<WordSide> {
  const words = plain(header)
    .split(/[^\p{L}]+/u)
    .filter(Boolean);
  const whole = words.join(" ");
  const padded = ` ${whole} `;
  const found = new Set<WordSide>();
  for (const [word, side] of HEADER_SIDES) {
    // A short word («in», «s») says a side only as the whole header.
    const named = word.length > 3 ? padded.includes(` ${word} `) : whole === word;
    if (named) found.add(side);
  }
  return found;
}

const onlySide = (found: ReadonlySet<WordSide>): Side | null => {
  const [side] = found;
  return found.size === 1 && side !== "neutral" ? side! : null;
};

/** `sideOfHeader` by the direction words alone, without the header dictionaries. */
export const markedSideOfHeader = (header: string): Side | null => onlySide(sidesInHeader(header));

/** The side a column's header suggests («Paid out (£)», «Betrag (+)»); null when it names none or both. */
export function sideOfHeader(header: string): Side | null {
  const found = sidesInHeader(header);
  return found.size > 0 ? onlySide(found) : wordHint(header).side;
}
