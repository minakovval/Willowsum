// What one text says about an account (ENG-05 FR 6). A full card number never leaves: only its last 4 digits, in a
// name too. Every text is cut to a bound, so the work is linear in the cells.
import { isCurrencyCode } from "@willowsum/domain-kernel";

import { monthOfName } from "../dates/month-names.ts";
import { stripInvisible } from "../text/clean.ts";
import { ACCOUNT_STEMS, CARD_WORD, FIGURE_OF_ANOTHER_KIND, LINE_LABEL, PERIOD_WORDS } from "./words.ts";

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

/** The value of a decimal digit of any script: each script has its ten digits in a row. */
function asciiDigit(char: string): string {
  const code = char.codePointAt(0)!;
  let value = 0;
  while (value < 9 && /\p{Nd}/u.test(String.fromCodePoint(code - value - 1))) value++;
  return String(value);
}

const clean = (text: string): string =>
  stripInvisible(text.slice(0, MAX_CHARS * 5))
    .normalize("NFKC")
    .replace(/[\p{Cf}\uE000]/gu, "")
    .replace(/\p{Pd}|\u2212/gu, "-")
    .replace(/(?!\d)\p{Nd}/gu, asciiDigit)
    .replace(/\s+/g, " ")
    .trim();

const IBAN = /(?<![\p{L}\p{N}])[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}(?![\p{L}\p{N}])/u;
const IBAN_ALL = new RegExp(IBAN.source, "giu");
/** A run of signs is tried from its start only, or a long one costs its square. */
const MASKED = /(?:[\d][\d ]{0,9})?(?<![*•xX])[*•xX]{2,}[ *•xX-]{0,20}\d{4}(?!\d)/u;
/** Digits parted by anything but letters: a card or account number however it is printed. */
const LONG_NUMBER = /\d(?:[^\p{L}\d]{0,3}\d){7,}/gu;
/** A card number, whole or in its printed groups, with its expiry date, its code or both after it. */
const CARD_AND_MORE =
  /^(\d{13,19}|\d{4}([ -])\d{4}\2\d{4}\2\d{4}|3\d{3}([ -])\d{6}\3\d{4,5})[^\p{L}\d]+(?:\d{1,4}[ ./-]{1,3}\d{1,4}(?:[^\p{L}\d]+\d{3,4})?|\d{3,4})$/u;
const RUN = /\d(?:[ -]{0,3}\d){3,}/g;

const digitsOf = (text: string): string => text.replace(/\D/g, "");
const tail = (text: string): string => `…${text.slice(-4)}`;

/** A text that may be shown: no IBAN, no long number and no card number in any grouping whole. */
export function shownText(text: string): string {
  let shown = clean(text)
    .replace(IBAN_ALL, (found) => tail(found.replace(/ /g, "")))
    .replace(LONG_NUMBER, (found) => tail(digitsOf(found)));
  // Each turn takes at least 9 digits away.
  for (let card = wholeCard(shown); card; card = wholeCard(shown))
    shown = shown.slice(0, card.start) + tail(card.digits) + shown.slice(card.end);
  return shown.slice(0, MAX_NAME_CHARS);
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
  for (const [found] of text.replace(TAIL_DATE, blank).matchAll(LONG_NUMBER)) {
    const digits = digitsOf(CARD_AND_MORE.exec(found)?.[1] ?? found);
    if (digits.length < 13 || digits.length > 19) continue;
    if (named || (/^[2-6]/.test(digits) && passesLuhn(digits))) return digits;
  }
  return null;
}

/** The groups of a card (4-4-4-4, 4-6-5 or 4-6-4), whatever but a date stands between them. */
const CARD_GROUPS =
  /(?:\d{4}(?:[^\d\uE000]{0,9}\d{4}){3}|3\d{3}[^\d\uE000]{0,9}\d{6}[^\d\uE000]{0,9}\d{4,5})(?!\d)/u;
/** The lengths of those groups: only they join across a word. */
const PRINT_GROUPS = /^(?:4,4,4,4(?:,3)?|4,6,[45])$/;
const WORD = /\p{L}{4,}/u;

/** A calendar date with its year, in either order. */
const FULL_DATE =
  /(?<!\d)(?:(?:19|20)\d\d([./-])(?:0?[1-9]|1[0-2])\1(?:0?[1-9]|[12]\d|3[01])|(?:0?[1-9]|[12]\d|3[01])([./-])(?:0?[1-9]|1[0-2])\2(?:19|20)\d\d)(?!\d)/g;
/** yyyymmdd with a real month and day. No card begins with 19 or 20, so none begins with such a run. */
const DAY_RUN = /^(?:19|20)\d\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/;
/**
 * A two-digit year or yyyymmdd is a date only after a number too long to be a card's group, or a card could hide
 * behind it: «4111 1111 11-11-11», «41111111 20261121».
 */
const TAIL_DATE =
  /(?<=\d{7}[^\p{L}\d]{1,3})(?:(?:0?[1-9]|[12]\d|3[01])([./-])(?:0?[1-9]|1[0-2])\1\d\d|\d\d([./-])(?:0?[1-9]|1[0-2])\2(?:0?[1-9]|[12]\d|3[01]))(?![./-]?\d)|(?<=\d{9}[^\p{L}\d]{1,3})(?:19|20)\d\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?!\d)/gu;
const blank = (date: string): string => "\uE000".repeat(date.length);
/** A date's digits are no part of a number and no number runs across it; positions in the text stay. */
const undated = (text: string): string => text.replace(TAIL_DATE, blank).replace(FULL_DATE, blank);

/** A card number parted by letters or long gaps, or with more digits after it: `cardIn` does not see it. */
function partedCard(text: string, named: boolean): string | null {
  const plain = undated(text);
  const group =
    CARD_GROUPS.exec(plain)?.[0] ??
    plain.split(/\uE000|\p{L}{4,}/u).find((part) => digitsOf(part).length >= 13);
  const all = digitsOf(group ?? "");
  const digits = all.length > 19 ? all.slice(0, 16) : all;
  if (digits.length < 13) return null;
  return named || (/^[2-6]/.test(digits) && passesLuhn(digits)) ? digits : null;
}

/** The length of an IBAN by its country: the ISO 13616 registry, then those that print one without being in it. */
const IBAN_LENGTHS: ReadonlyMap<string, number> = new Map(
  Object.entries({
    15: "NO",
    16: "BE",
    18: "DK FI FK FO GL NL SD",
    19: "MK SI",
    20: "AT BA EE KZ LT LU MN XK",
    21: "CH HR LI LV",
    22: "BG BH CR DE GB GE IE ME RS VA",
    23: "AE GI IL IQ OM SO TL",
    24: "AD CZ ES MD PK RO SA SE SK TN VG",
    25: "LY PT ST AO CV GW MZ",
    26: "IS TR DZ IR",
    27: "BI DJ FR GR IT MC MR SM CF CG CM GA GQ KM MG TD",
    28: "AL AZ BY CY DO GT HN HU LB NI PL SV BF BJ CI MA ML NE SN TG",
    29: "BR EG PS QA UA",
    30: "JO KW MU YE",
    31: "MT SC",
    32: "LC",
    33: "RU",
  }).flatMap(([length, countries]) => countries.split(" ").map((code) => [code, Number(length)] as const)),
);

/** The country's length and the check digits of an IBAN: the check alone takes 1 in 97 of «MC5555…» for one. */
function isIban(text: string): boolean {
  if (IBAN_LENGTHS.get(text.slice(0, 2)) !== text.length) return false;
  let rest = 0;
  for (const char of text.slice(4) + text.slice(0, 4)) {
    const value = parseInt(char, 36);
    rest = (rest * (value > 9 ? 100 : 10) + value) % 97;
  }
  return rest === 1;
}

/**
 * A whole card number printed in any grouping: the digits from the start of a run to the end of a run. No join grows
 * past 19 digits, so the work stays linear.
 */
function wholeCard(text: string): { digits: string; start: number; end: number } | null {
  const plain = undated(text);
  const runs = [...plain.matchAll(/\d+/g)];
  for (let from = 0; from < runs.length; from++) {
    if (DAY_RUN.test(runs[from]![0])) continue;
    let digits = "";
    let worded = false;
    const groups: number[] = [];
    for (let to = from; to < runs.length; to++) {
      const { 0: run, index } = runs[to]!;
      const before = to > from ? plain.slice(runs[to - 1]!.index + runs[to - 1]![0].length, index) : "";
      digits += run;
      if (digits.length > 19 || before.includes("\uE000")) break;
      worded ||= WORD.test(before);
      groups.push(run.length);
      if (worded && !PRINT_GROUPS.test(groups.join())) continue;
      if (digits.length >= 13 && /^[2-6]/.test(digits) && passesLuhn(digits))
        return { digits, start: runs[from]!.index, end: index + run.length };
    }
  }
  return null;
}

/**
 * An account number in the printed groups of its country, proved by its own check digits (Polish 2-4-4-4-4-4-4, French
 * 5-5-11-2): some of its groups may look like a card by chance.
 */
function isNational(printed: string): boolean {
  const digits = digitsOf(printed);
  if (/^\d{2}(?:[ -]\d{4}){6}$/.test(printed)) return isIban(`PL${digits}`);
  return /^\d{5}[ -]\d{5}[ -]\d{11}[ -]\d{2}$/.test(printed) && BigInt(digits) % 97n === 0n;
}

/**
 * The last guard: whatever read the text, neither a number nor a name leaves with a whole card number in it. Where a
 * card is named, any digits enough for one count, also with others glued to them.
 */
function guarded(found: AccountRef, seen: string, named: boolean): AccountRef {
  const card = wholeCard(seen);
  if (card) return { ...found, number: null, last4: card.digits.slice(-4), name: null };
  return named && digitsOf(seen).length >= 13 ? { ...found, number: null, name: null } : found;
}

/** «… 32 Savings»: words after an IBAN are not its last groups. */
function withoutWords(found: string): string {
  const groups = found.split(" ");
  for (let n = groups.length; n > 0; n--) {
    const text = groups.slice(0, n).join("");
    if (text.length >= 15 && isIban(text)) return text;
  }
  return found;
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

/** What a text says beside its number: «Savings», a bank code, a sub-account; empty when nothing but a currency. */
function beside(seen: string, found: string): string {
  const rest = seen.replace(found, " ").trim();
  return /[\p{L}\p{N}]/u.test(rest) && !isCurrencyCode(rest) ? rest : "";
}

const keyEnd = (more: string): string => (more ? `|${more.toLowerCase()}` : "");
const besideName = (number: string, more: string): string =>
  `${tail(number)} ${shownText(more)}`.slice(0, MAX_NAME_CHARS);

/** Whether a number of the file is not the chosen account's. A card says nothing about it (ENG-05 FR 11). */
export function isOtherNumber(found: AccountRef, chosen: string): boolean {
  if (found.card) return false;
  const number = compact(chosen);
  return found.number
    ? compact(found.number) !== number
    : found.last4 !== null && !number.endsWith(found.last4);
}
export const compact = (number: string): string => number.replace(/[\s-]/g, "").toUpperCase();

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
    const number = withoutWords(iban).replace(/ /g, "");
    // «MC5555…», «№4111…»: a card number after two letters has the shape of an IBAN.
    // The country's length and the check digits prove an IBAN, in a card's column or line too.
    const inside = isIban(number) ? null : (cardIn(seen, named) ?? partedCard(seen, named));
    if (inside) return ref("card", inside, { strong: true, last4: inside.slice(-4) });
    const found = ref("iban", number, { strong: true, number, last4: number.slice(-4) });
    return isIban(number) ? found : guarded(found, seen, named);
  }
  const full = cardIn(seen, named);
  if (full) return ref("card", full, { strong: true, last4: full.slice(-4) });
  const masked = MASKED.exec(seen)?.[0];
  if (masked) {
    const more = beside(seen, masked);
    const name = more ? besideName(masked, more) : null;
    const id = masked.replace(/[^\d]+/g, "*") + keyEnd(more);
    return guarded(ref("masked", id, { last4: masked.slice(-4), name }), seen, named);
  }
  const printed = [...seen.matchAll(RUN)].map(([found]) => found);
  const runs = printed.map((found) => found.replace(/[ -]/g, ""));
  const long = runs.filter((run) => run.length >= MIN_STRONG_DIGITS);
  const alone = /^\d[\d -]*( [A-Z]{3})?$/.test(seen);
  const number = long.length === 1 ? long[0]! : alone && runs.length === 1 ? runs[0]! : null;
  if (number) {
    // «1234567.01» and «1234567.02», «00123456 Savings» and «00123456 Checking» are not one account.
    const whole = printed[runs.indexOf(number)]!;
    const more = beside(seen, whole);
    const name = more ? besideName(number, more) : null;
    const strong = number.length >= MIN_STRONG_DIGITS && more === "";
    // Of a card-labelled number too short to be a card, only the end is kept.
    const kept = named ? null : number;
    const last4 = number.slice(-4);
    return guarded(
      ref("number", number + keyEnd(more), { strong, card: named, number: kept, last4, name }),
      isNational(whole) ? more : seen,
      named,
    );
  }
  // Digits parted by letters or long gaps may still be the whole number of a card.
  const parted = partedCard(seen, named);
  if (parted) return ref("card", parted, { last4: parted.slice(-4) });
  return guarded(ref("name", seen.toLowerCase(), { name: shownText(seen) }), seen, named);
}

const DATES = /\d{1,4}[./-]\d{1,2}[./-]\d{1,4}|(?<!\d)(?:19|20)\d{6}(?!\d)/g;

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
    // Labelled «Account», even digits of a card's shape name an account; the full number still stays inside.
    return found && { ...found, card };
  }
  const bare = accountOf(text);
  const whole =
    bare?.key.startsWith("iban:") && text.replace(/ /g, "").length <= bare.key.length - "iban:".length + 3;
  if (whole) return bare;
  // A masked number alone on a line is a card's.
  return bare?.key.startsWith("masked:") && MASKED.exec(text)?.[0] === text ? { ...bare, card: true } : null;
}

const SOME_NUMBER = /\d(?:[ -]?\d){5,}|[*•xX]{2}[ *•xX-]*\d{4}/;

/** What a text says after a number, without currencies: «Savings», «0100». */
function afterNumber(text: string, number: string): string {
  const upper = text.toUpperCase();
  // `number` has only letters and digits.
  const found = new RegExp([...number].join("[ -]{0,3}"), "u").exec(upper);
  const words = (found ? text.slice(found.index + found[0].length) : text).split(/[^\p{L}\p{N}]+/u);
  return words.filter((word) => word !== "" && !isCurrencyCode(word)).join(" ");
}

/**
 * A line that speaks of an account and has a number, in a form `lineAccount` does not read: the account when the line
 * has one full number, else null. It tells accounts apart but proves and joins none. Undefined for any other line. A card's line says nothing (ENG-05 FR 11), nor does a
 * date or the figure of a balance, an amount or a reference.
 */
export function unreadAccountLine(cells: readonly string[]): AccountRef | null | undefined {
  const text = clean(cells.join(" ").slice(0, MAX_CHARS * 5));
  if (!ACCOUNT_STEMS.test(text.toLowerCase()) || CARD_WORD.test(text)) return undefined;
  const rest = text.replace(DATES, " ").replace(FIGURE_OF_ANOTHER_KIND, " ");
  if (!SOME_NUMBER.test(rest) && !IBAN.test(rest.toUpperCase())) return undefined;
  const found = accountOf(rest);
  // An IBAN, the longest number of an account, has 34 characters.
  if (!found?.number || found.number.length > 34) return null;
  const { number, last4 } = found;
  const more = afterNumber(rest, number);
  const kind = found.key.slice(0, found.key.indexOf(":"));
  return ref(kind, number + keyEnd(more), { number, last4, name: more ? besideName(number, more) : null });
}

/** A sheet name that is a number long enough for an account's and no date. */
export function numberedName(name: string): string | null {
  const text = clean(name.slice(0, MAX_CHARS)).replace(DATES, " ").trim();
  const digits = text.replace(/[ -]/g, "");
  return /^\d[\d -]*$/.test(text) && digits.length >= 8 && !/^\d{4}(?:19|20)\d\d$/.test(digits)
    ? digits
    : null;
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
