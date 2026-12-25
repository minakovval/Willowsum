// What one text says about an account (ENG-05 FR 6). A full card number never leaves: only its last 4 digits, in a
// name too. Every text is cut to a bound, so the work is linear in the cells.
import { isCurrencyCode } from "@willowsum/domain-kernel";

import { monthOfName } from "../dates/month-names.ts";
import { stripInvisible } from "../text/clean.ts";
import { CARD_WORD, LINE_LABEL, PERIOD_WORDS } from "./words.ts";

const MAX_CHARS = 200;
const MAX_NAME_CHARS = 60;
/** A shorter number may be a year or a counter: it joins nothing across parts of a file. */
const MIN_STRONG_DIGITS = 6;

export interface AccountRef {
  /** Internal identity, with the whole number: it never leaves this folder. */
  readonly key: string;
  /** A full number or IBAN, so parts with it are one account. */
  readonly strong: boolean;
  /** A card: it names no account to split off or to compare with an account's number (ENG-05 FR 11). */
  readonly card: boolean;
  /** As printed without spaces, leading zeros kept; to be stored encrypted. Never a card number. */
  readonly number: string | null;
  readonly last4: string | null;
  /** Words that name the account, long numbers cut to their last 4 digits. */
  readonly name: string | null;
}

const clean = (text: string): string =>
  stripInvisible(text.slice(0, MAX_CHARS * 5))
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim();

const IBAN = /(?<![\p{L}\p{N}])[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}(?![\p{L}\p{N}])/u;
const IBAN_ALL = new RegExp(IBAN.source, "giu");
const MASKED = /(?:[\d][\d ]{0,9})?[*•xX]{2,}[ *•xX-]{0,20}\d{4}(?!\d)/u;
/** Digits parted by the separators a card or account number is printed with. */
const LONG_NUMBER = /\d(?:[ ./_-]{0,3}\d){7,}/g;
const RUN = /\d(?:[ -]{0,3}\d){3,}/g;

const digitsOf = (text: string): string => text.replace(/\D/g, "");
const tail = (text: string): string => `…${text.slice(-4)}`;

/** A text that may be shown: no IBAN and no long number whole. */
export function shownText(text: string): string {
  return clean(text)
    .replace(IBAN_ALL, (found) => tail(found.replace(/ /g, "")))
    .replace(LONG_NUMBER, (found) => tail(digitsOf(found)))
    .slice(0, MAX_NAME_CHARS);
}

function passesLuhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const digit = Number(digits[digits.length - 1 - i]) * (i % 2 === 0 ? 1 : 2);
    sum += digit > 9 ? digit - 9 : digit;
  }
  return sum % 10 === 0;
}

/** The full card number in a text, or null: 13–19 digits of a card's shape, any such digits where a card is named. */
function cardIn(text: string, named: boolean): string | null {
  for (const [found] of text.matchAll(LONG_NUMBER)) {
    const digits = digitsOf(found);
    if (digits.length < 13 || digits.length > 19) continue;
    if (named || (/^[2-6]/.test(digits) && passesLuhn(digits))) return digits;
  }
  return null;
}

const ref = (kind: string, id: string, given: Partial<Omit<AccountRef, "key">>): AccountRef => ({
  key: `${kind}:${id}`,
  strong: false,
  card: kind === "card",
  number: null,
  last4: null,
  name: null,
  ...given,
});

/** The account a cell or the value after a label names; null for an empty one. */
export function accountOf(text: string, card = false): AccountRef | null {
  const seen = clean(text).slice(0, MAX_CHARS);
  if (seen === "") return null;
  const named = card || CARD_WORD.test(seen);
  const upper = seen.toUpperCase();
  let iban = IBAN.exec(upper)?.[0];
  const last = iban?.split(" ").at(-1);
  // «… 32 EUR»: a currency after the IBAN is not its last group.
  if (iban && last && last !== iban && isCurrencyCode(last)) iban = iban.slice(0, -last.length);
  if (iban) {
    const number = iban.replace(/ /g, "");
    return ref("iban", number, { strong: true, number, last4: number.slice(-4) });
  }
  const full = cardIn(seen, named);
  if (full) return ref("card", full, { strong: true, last4: full.slice(-4) });
  const masked = MASKED.exec(seen)?.[0];
  if (masked) return ref("masked", masked.replace(/[^\d]+/g, "*"), { last4: masked.slice(-4) });
  const runs = [...seen.matchAll(RUN)].map(([found]) => found.replace(/[ -]/g, ""));
  const long = runs.filter((run) => run.length >= MIN_STRONG_DIGITS);
  const alone = /^\d[\d -]*( [A-Z]{3})?$/.test(seen);
  const number = long.length === 1 ? long[0]! : alone && runs.length === 1 ? runs[0]! : null;
  if (number) {
    const strong = number.length >= MIN_STRONG_DIGITS;
    // Of a card-labelled number too short to be a card, only the end is kept.
    const kept = named ? null : number;
    return ref("number", number, { strong, card: named, number: kept, last4: number.slice(-4) });
  }
  return ref("name", seen.toLowerCase(), { name: shownText(seen) });
}

/** The account a line above or inside a table names: a label and its value, an IBAN or a masked card alone. */
export function lineAccount(cells: readonly string[]): AccountRef | null {
  const filled = cells.map((cell) => cell.trim()).filter((cell) => cell !== "");
  if (filled.length === 0 || filled.length > 2) return null;
  const text = clean(filled.join(" "));
  if (text.length > MAX_CHARS) return null;
  const label = LINE_LABEL.exec(text);
  if (label) {
    const [, word, colon, value] = label;
    // Without a colon only a number follows a label: «Account holder …» names no account.
    if (colon === "" && !/^(?:\d|[*•xX]{2}|[A-Z]{2}\d{2})/.test(value!)) return null;
    const card = CARD_WORD.test(word!);
    const found = accountOf(value!, card);
    return found && card ? { ...found, card } : found;
  }
  const bare = accountOf(text);
  const whole = bare?.key.startsWith("iban:") && text.replace(/ /g, "").length <= bare.number!.length + 3;
  if (whole) return bare;
  // A masked number alone on a line is a card's.
  return bare?.key.startsWith("masked:") && MASKED.exec(text)?.[0] === text ? { ...bare, card: true } : null;
}

/** A sheet named by a year, a month or a period: its name only orders the variants. */
export function isPeriodName(name: string): boolean {
  const words =
    clean(name)
      .slice(0, MAX_CHARS)
      .toLowerCase()
      .match(/\p{L}+|\d+/gu) ?? [];
  return (
    words.length > 0 &&
    words.every(
      (word) =>
        /^(?:\d{1,2}|(?:19|20)\d\d)$/.test(word) || PERIOD_WORDS.has(word) || monthOfName(word) !== null,
    )
  );
}
