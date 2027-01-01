// What one text of a file says about a currency (ENG-05 FR 1, FR 3). Only a code or an unambiguous name says which; a
// sign or a shared name only narrows. Texts are cut to a bound, so the work is linear in the cells.
import { currencyInfo, isCurrencyCode } from "@willowsum/domain-kernel";

import { MAX_SHAPED_CHARS } from "../table/shape.ts";
import { stripInvisible } from "../text/clean.ts";
import { shortForm } from "./beside.ts";
import * as data from "./words.ts";

/** The pinned ISO 4217 table of the kernel is the only one (ENG-05 FR 1). */
export const minorDigits = (code: string): number => currencyInfo(code).minorUnits;

export interface Mention {
  readonly codes: readonly string[];
  /** Candidates of each sign or shared name found. */
  readonly shared: readonly (readonly string[])[];
}

/**
 * `cell`: a whole currency cell or the text beside a number; `header`: a column name; `line`: a line above a table;
 * `order`: a line or a sheet name read only to order choices, so a name counts wherever it stands (never a proof).
 */
export type MentionPlace = "cell" | "header" | "line" | "order";

const NONE: Mention = Object.freeze({ codes: [], shared: [] });

const NAMES: ReadonlyMap<string, string> = new Map(
  Object.entries(data.CURRENCY_NAMES).flatMap(([code, names]) => names.map((name) => [name, code] as const)),
);
const SHARED: ReadonlyMap<string, readonly string[]> = new Map(
  data.SHARED_NAMES.flatMap(([names, codes]) => names.map((name) => [name, codes] as const)),
);
const MAX_NAME_WORDS = 3;
const SIGN = /\p{Sc}|(?<![\p{L}\p{N}])kr(?![\p{L}])/giu;
/** The letters right before a «$», where they stand on their own: at most two. */
const DOLLAR_LETTERS = /(?<!\p{L})[A-Z]{1,2}$/u;
const WORD = /\p{L}+/gu;

/** Candidates of a sign nobody lists, or of the part of a text past the bound: no code fits them. */
const UNKNOWN: readonly string[] = Object.freeze([]);
/** Lines above a table and column names are longer than cells. */
const MAX_LINE_CHARS = 512;

/** A short form where a column name says its money: in brackets, after a comma, or as the last word. */
const NAMED_SHORT = /[([]\s*([\p{L}.]{2,4})\s*[)\]]|(?:,|\s)\s*([\p{L}.]{2,4})$/gu;

const plain = (text: string, bound: number = MAX_LINE_CHARS): string =>
  stripInvisible(text.slice(0, bound)).normalize("NFC").trim();

export function mentionOf(text: string, place: MentionPlace): Mention {
  const bound = place === "cell" ? MAX_SHAPED_CHARS : MAX_LINE_CHARS;
  const seen = plain(text, bound);
  if (seen === "") return NONE;
  const short = place === "cell" && text.length <= bound ? shortForm(seen) : undefined;
  if (short) return { codes: [], shared: [short] };
  const codes = new Set<string>();
  const shared: (readonly string[])[] = text.length > bound ? [UNKNOWN] : [];
  for (const { 0: sign, index } of seen.matchAll(SIGN)) {
    const letters =
      sign === "$" ? DOLLAR_LETTERS.exec(seen.slice(Math.max(0, index - 3), index))?.[0] : undefined;
    const own = letters === undefined ? undefined : data.DOLLAR_PREFIXES.get(letters);
    shared.push(own ?? data.SIGNS[sign.toLowerCase()] ?? UNKNOWN);
  }
  if (place === "header") {
    for (const [, bracketed, last] of seen.matchAll(NAMED_SHORT)) {
      const named = shortForm((bracketed ?? last)!);
      if (named) shared.push(named);
    }
  }
  if (place === "cell" && seen.length === 3 && isCurrencyCode(seen.toUpperCase())) {
    return { codes: [seen.toUpperCase()], shared };
  }
  const words = [...seen.matchAll(WORD)];
  const lower = words.map(([word]) => word.toLowerCase());
  /** Whether a currency is expected where the words `from` to `to` stand. */
  const expected = (from: number, to: number): boolean => {
    if (place === "cell") return true;
    const start = words[from]!.index;
    const end = words[to]!.index + words[to]![0].length;
    const before = seen.slice(0, start).trimEnd();
    const after = seen.slice(end);
    // A whole line may be one word («ALL»): there only a name counts.
    if (start === 0 && after === "") return place === "header" || !data.WORD_CODES.has(words[from]![0]);
    if (/[([]$/u.test(before) && /^\s*[)\]]/u.test(after)) return true;
    // «1 000,00 TRY» ends there; «31.01.2026 ALL ACCOUNTS» goes on.
    if (/\p{N}$/u.test(before) && /^\s*(?:$|[,;.)])/u.test(after)) return true;
    const previous = lower[from - 1] ?? "";
    return data.CURRENCY_WORDS.has(previous) || (place === "header" && data.IN_WORDS.has(previous));
  };
  /** A word-like code that may be meant here («500,00 RON on 01.01.2026»), though a date before it says nothing. */
  const possible = (at: number, end: number): boolean => {
    const before = seen.slice(0, at).trimEnd();
    if (before === "") return seen.slice(end) === "";
    return /\p{N}$/u.test(before) && !/\p{N}{1,4}([./-])\p{N}{1,2}\1\p{N}{2,4}$/u.test(before);
  };
  for (let i = 0; i < words.length; i++) {
    const [word] = words[i]!;
    const at = words[i]!.index;
    // A code is three capitals on their own: no part of an account number or a longer word.
    const alone = !/\p{N}/u.test((seen[at - 1] ?? "") + (seen[at + word.length] ?? ""));
    if (alone && /^[A-Z]{3}$/.test(word) && isCurrencyCode(word)) {
      if (!data.WORD_CODES.has(word) || expected(i, i)) codes.add(word);
      // Not enough to prove it, but enough to keep another code from being proven.
      else if (possible(at, at + word.length)) shared.push([word]);
      continue;
    }
    for (let size = Math.min(MAX_NAME_WORDS, words.length - i); size > 0; size--) {
      const name = lower.slice(i, i + size).join(" ");
      const code = NAMES.get(name);
      const candidates = SHARED.get(name);
      if (!code && !candidates) continue;
      if (candidates) shared.push(candidates);
      else if (place === "header" || place === "order" || expected(i, i + size - 1)) codes.add(code!);
      i += size - 1;
      break;
    }
  }
  return { codes: [...codes], shared };
}

/** Whether a whole cell is currencies and nothing else («Swiss franc», «CHF (Swiss franc)»), not a text that names one. */
export function isCurrencyText(text: string): boolean {
  if (text.length > MAX_SHAPED_CHARS) return false;
  const seen = plain(text, MAX_SHAPED_CHARS);
  if (/\p{N}/u.test(seen)) return false;
  if (shortForm(seen)) return true;
  const words = seen.match(WORD) ?? [];
  const lower = words.map((word) => word.toLowerCase());
  for (let i = 0; i < words.length;) {
    let size = Math.min(MAX_NAME_WORDS, words.length - i);
    const named = (name: string) => NAMES.has(name) || SHARED.has(name);
    while (size > 0 && !named(lower.slice(i, i + size).join(" "))) size--;
    if (size === 0 && /^[A-Z]{3}$/.test(words[i]!) && isCurrencyCode(words[i]!)) size = 1;
    if (size === 0) return false;
    i += size;
  }
  return words.length > 0;
}

export type HeaderKind = "account" | "original" | "purchase" | "converted" | null;

/** What a column name says the column is. A name never proves a role. */
export function headerKind(header: string): HeaderKind {
  const name = plain(header).toLowerCase().replace(/\s+/g, " ");
  const has = (phrases: readonly string[]) => phrases.some((phrase) => name.includes(phrase));
  if (has(data.ACCOUNT_HEADERS)) return "account";
  if (has(data.ORIGINAL_HEADERS)) return "original";
  if (has(data.PURCHASE_HEADERS)) return "purchase";
  const code = data.CONVERTED_HEADER.exec(name)?.[1];
  return code && isCurrencyCode(code.toUpperCase()) ? "converted" : null;
}

/**
 * Whether a column name says a cashback or a reward and nothing else: such a column is never taken for the purchase. A
 * name with any word nobody lists («Amount net of cashback») may head the purchase and is left as any other.
 */
export function namesCashback(header: string): boolean {
  if (headerKind(header) !== null) return false;
  const words = plain(header).toLowerCase().match(WORD) ?? [];
  const isStem = (word: string) => data.CASHBACK_STEMS.some((stem) => word.startsWith(stem));
  const isBeside = (word: string) =>
    data.BESIDE_CASHBACK.includes(word) || isCurrencyCode(word.toUpperCase());
  const says = words.some(isStem) || words.join(" ").includes("cash back");
  return says && words.every((word) => isStem(word) || isBeside(word));
}
