// The roles a column header can stand for (ENG-06 FR 2). The whole header is compared; every role of every language is
// returned and nothing is chosen. Nothing calls it yet.
import { isCurrencyCode } from "@willowsum/domain-kernel";
import { EAST_DICTIONARIES } from "./headers-east.ts";
import { LOCAL_DICTIONARIES } from "./headers-local.ts";
import { NORTH_DICTIONARIES } from "./headers-north.ts";
import { WEST_DICTIONARIES } from "./headers-west.ts";
import type { Dictionary, HeaderRole } from "./types.ts";

export const DICTIONARIES = {
  ...WEST_DICTIONARIES,
  ...EAST_DICTIONARIES,
  ...NORTH_DICTIONARIES,
  ...LOCAL_DICTIONARIES,
};

export type WordsLanguage = keyof typeof DICTIONARIES;

export interface HeaderMatch {
  readonly role: HeaderRole;
  readonly language: WordsLanguage;
}

/** A longer cell is no header; checked before `normalize`, which is quadratic on a long run of combining marks. */
const MAX_HEADER_LENGTH = 1_000;

const LOCAL_CURRENCY: ReadonlySet<string> = new Set(["грн", "zł", "kč", "kr", "ft", "lei", "лв"]);

/** A short group in brackets; the bounded length keeps the search linear. */
const BRACKETED = /[([]([^()[\]]{1,8})[)\]]/gu;

const isCurrency = (text: string): boolean =>
  /^\p{Sc}$/u.test(text) ||
  LOCAL_CURRENCY.has(text) ||
  (/^[a-z]{3}$/.test(text) && isCurrencyCode(text.toUpperCase()));

/** Lower case, one space between words, no punctuation and no currency in brackets; «$» stays («CAD$»). */
export function normalizeHeader(header: string): string {
  return header
    .normalize("NFKC")
    .toLowerCase()
    .replace(BRACKETED, (group, inside: string) =>
      isCurrency(inside.trim().replace(/\.$/, "")) ? " " : group,
    )
    .replace(/[^\p{L}\p{M}\p{N}$]+/gu, " ")
    .trim();
}

const PLAIN_LETTERS: Readonly<Record<string, string>> = { ø: "o", ł: "l", ß: "ss", æ: "ae", đ: "d" };

/** The same word typed without diacritics. Only Latin and Greek lose marks: «й» and «ї» are letters of their own. */
const fold = (text: string): string =>
  text
    .normalize("NFD")
    .replace(/([\p{Script=Latin}\p{Script=Greek}])\p{M}+/gu, "$1")
    .normalize("NFC")
    .replace(/[øłßæđ]/g, (letter) => PLAIN_LETTERS[letter]!);

const INDEX = new Map<string, HeaderMatch[]>();
for (const [language, dictionary] of Object.entries(DICTIONARIES) as [WordsLanguage, Dictionary][]) {
  for (const [role, words] of Object.entries(dictionary.headers) as [HeaderRole, readonly string[]][]) {
    for (const key of new Set(words.map(fold))) {
      const matches = INDEX.get(key) ?? [];
      matches.push(Object.freeze({ role, language }));
      INDEX.set(key, matches);
    }
  }
}

for (const matches of INDEX.values()) Object.freeze(matches);

const NO_ROLES: readonly HeaderMatch[] = Object.freeze([]);

export function rolesOfHeader(header: string): readonly HeaderMatch[] {
  if (header.length > MAX_HEADER_LENGTH) return NO_ROLES;
  return INDEX.get(fold(normalizeHeader(header))) ?? NO_ROLES;
}
