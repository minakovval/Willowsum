// What may stand beside a number as its currency: a sign, a code, or a word of the data of `words.ts`. One rule for every
// place that reads a number, so a new word is a new entry there. A direction mark («CR», «D») is none. Linear.
import * as data from "./words.ts";

const SHORT_IN_ANY_CASE: ReadonlyMap<string, readonly string[]> = new Map(
  [...data.SHORT_FORMS].map(([form, codes]) => [form.toLowerCase(), codes] as const),
);

/** The candidates of a text that is a short form and nothing else. Another letter case narrows as the listed one does. */
export function shortForm(seen: string): readonly string[] | undefined {
  const form = seen.replace(/\.$/u, "");
  const listed = data.SHORT_FORMS.get(form);
  if (listed) return listed;
  const lower = form.toLowerCase();
  const counts = form !== seen || data.ANY_CASE_WITHOUT_DOT.has(lower);
  return counts ? SHORT_IN_ANY_CASE.get(lower) : undefined;
}

const SIGN_OR_CODE = new RegExp(
  String.raw`^(?:(?:${[...data.DOLLAR_PREFIXES.keys()].join("|")})\$|\p{Sc}|[A-Z]{3})$`,
  "u",
);

/** Longer than any sign, code, short form or name of the list. */
const LONGEST = 8;

/** Whether the whole text, without spaces around it, is a currency as it is printed beside a number. */
export function isCurrencyBeside(text: string): boolean {
  // A long cell is no currency and is no key of a look-up.
  if (text.length > LONGEST) return false;
  if (SIGN_OR_CODE.test(text)) return true;
  return data.NAMES_BESIDE.has(text.replace(/\.$/u, "")) || shortForm(text) !== undefined;
}

/** A word with its final dot, or a sign with the letters before it. */
const PRINTED = /\p{L}+(?:\$|\.)?/gu;

/** The text with every currency written in letters turned into «€», so a shape reads it where it reads a sign. */
export const asSigns = (text: string): string =>
  text.replace(PRINTED, (word) => (isCurrencyBeside(word) ? "€" : word));
