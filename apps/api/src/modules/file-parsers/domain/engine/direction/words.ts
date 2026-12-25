// Looking a printed word up in the direction dictionary (ENG-03 FR 3, FR 5). What is found only suggests a side.
import type { TextAllowed } from "../numbers/parse.ts";
import { DIRECTION_MARKS, DIRECTION_WORDS } from "../table/figure-words.ts";

/** `in`: money comes to the holder; `out`: it leaves. */
export type Side = "in" | "out";
export type WordSide = Side | "neutral";

const entries = (words: Partial<Record<WordSide, readonly string[]>>): [string, WordSide][] =>
  Object.entries(words).flatMap(([side, list]) =>
    list.map((word): [string, WordSide] => [word, side as WordSide]),
  );

const MARKS: ReadonlyMap<string, WordSide> = new Map(entries(DIRECTION_MARKS));
const WORDS: ReadonlyMap<string, WordSide> = new Map([...entries(DIRECTION_WORDS), ...MARKS]);

const plain = (text: string): string => text.trim().toLowerCase();

/** The side a whole mark or word suggests, or null for any other text: no part of a longer text counts. */
export const sideOfWord = (text: string): WordSide | null => WORDS.get(plain(text)) ?? null;

/** For `parseNumber`: only a whole direction mark may stand beside the number, so «EUR.50» never reads as 50. */
export const allowsDirectionMark: TextAllowed = (text) => MARKS.has(plain(text));

/** The side a column's header suggests («Paid out (£)»); null when it names none or both. */
export function sideOfHeader(header: string): Side | null {
  const words = plain(header)
    .split(/[^\p{L}]+/u)
    .filter(Boolean);
  const whole = words.join(" ");
  const padded = ` ${whole} `;
  const found = new Set<WordSide>();
  for (const [word, side] of WORDS) {
    // A short word («in», «s») says a side only as the whole header.
    const named = word.length > 3 ? padded.includes(` ${word} `) : whole === word;
    if (named) found.add(side);
  }
  const [side] = found;
  return found.size === 1 && side !== "neutral" ? side! : null;
}
