import { currencySymbolOf, translate, type Locale, type MessageKey } from "@willowsum/i18n";
import { isCurrencyCode } from "@willowsum/domain-kernel";
import { parseAmountInput, type ParsedAmount } from "./amount.ts";

/**
 * CMP-02@ds FR 11 and FR 12: what a person types or pastes into an amount field of one currency — its sign, code or
 * usual word beside the number, or a longer text with one amount in it. Amounts stay decimal strings. The text is
 * read here, in the browser, and goes nowhere else: not sent, not logged, not stored.
 */

/** How people write the main currencies, beyond the symbol, the code and the names of the messages. */
const USUAL: Readonly<Record<string, readonly string[]>> = {
  EUR: ["€", "евро"],
  UAH: ["₴", "грн", "гривню"],
  USD: ["$", "US$", "долар", "долари", "доларів", "долара", "dollar", "dollars"],
  GBP: ["£", "фунт", "фунти", "фунтів"],
  PLN: ["zł", "зл", "злотий", "злоті", "злотих"],
  CHF: ["франк", "франки", "франків"],
  CZK: ["Kč"],
};
const SYMBOLS = ["€", "$", "US$", "£", "¥", "₴", "₽", "₺", "₹", "₩", "₪", "zł", "Kč"];
const FORMS = ["one", "few", "many", "other"] as const;

function wordsOf(currency: string): string[] {
  const words = [currency, ...(USUAL[currency] ?? [])];
  for (const locale of ["uk", "en"] as const) {
    words.push(currencySymbolOf(locale, currency));
    for (const form of FORMS) {
      const key = `amount.spoken.currency.${currency}.${form}`;
      const name = translate(locale, key as MessageKey);
      if (name !== key) words.push(name);
    }
  }
  return words;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A word of letters stands alone («грн», not inside «грнн»); a sign may touch anything. */
const pattern = (word: string) =>
  `${/^\p{L}/u.test(word) ? "(?<!\\p{L})" : ""}${escape(word)}${/\p{L}$/u.test(word) ? "(?!\\p{L})" : ""}`;

interface Marks {
  /** Matches any way of writing any currency we know, the longest first. */
  any: string;
  own: (mark: string) => boolean;
}

function marksOf(currency: string): Marks {
  const own = wordsOf(currency);
  const all = new Set([...own, ...SYMBOLS, ...Object.keys(USUAL).flatMap(wordsOf)]);
  const words = [...all].sort((a, b) => b.length - a.length).map(pattern);
  const lower = new Set(own.map((w) => w.toLowerCase()));
  return {
    // Any other ISO code is written in capitals («SEK»); «all» and «top» are words, not currencies.
    any: `(?:${words.join("|")})`,
    own: (mark) => lower.has(mark.toLowerCase()),
  };
}

/** The currency beside a number: before or after it, or undefined. */
function markBeside(before: string, after: string, marks: Marks): string | undefined {
  const found =
    new RegExp(`^[\\s\\u00a0\\u202f]*(${marks.any})`, "iu").exec(after)?.[1] ??
    new RegExp(`(${marks.any})\\.?[\\s\\u00a0\\u202f]*[-\\u2212]?$`, "iu").exec(before)?.[1];
  if (found) return found;
  const code =
    /^\s*([A-Z]{3})(?![A-Za-z])/.exec(after)?.[1] ?? /(?<![A-Za-z])([A-Z]{3})\s*$/.exec(before)?.[1];
  return code && isCurrencyCode(code) ? code : undefined;
}

/** The number of an amount: as the language writes it, or «1.250,00» / «1,250.00», which have one meaning. */
function readNumber(text: string, locale: Locale, places: number): ParsedAmount {
  const parsed = parseAmountInput(text, locale, places);
  if (parsed.problem !== "invalid") return parsed;
  const plain = text.replace(/[\s\u00a0\u202f]/g, "").replace(/\u2212/g, "-");
  const m =
    /^(-?\d{1,3}(?:\.\d{3})+|-?\d+),(\d{1,2})$/.exec(plain) ??
    /^(-?\d{1,3}(?:,\d{3})+)\.(\d{1,2})$/.exec(plain);
  if (!m) return parsed;
  const whole = (m[1] ?? "").replace(/[.,]/g, "");
  return parseAmountInput(`${whole}.${m[2] ?? ""}`, "uk", places);
}

/** The text without one currency mark of its own at the start or the end, or null when it has none there. */
function withoutOwnMark(text: string, marks: Marks): string | null {
  const sign = /^[-\u2212]/.test(text) ? "-" : "";
  let rest = text.slice(sign.length).trim();
  let stripped = false;
  for (const [edge, at] of [
    [`^(${marks.any})\\.?\\s*`, "start"],
    [`\\s*(${marks.any})\\.?$`, "end"],
  ] as const) {
    const m = new RegExp(edge, "iu").exec(rest);
    if (m && marks.own(m[1] ?? "")) {
      rest = at === "start" ? rest.slice(m[0].length) : rest.slice(0, m.index);
      stripped = true;
    }
  }
  return stripped ? `${sign}${rest}` : null;
}

const NUMBER = /(?<![\d.,])(?:\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?![\d])(?:[.,]\d+)?|\d+(?:[.,]\d+)*)/g;

/** Whether some number in the text is written with a currency that is not the field's. */
function hasOtherCurrency(text: string, marks: Marks): boolean {
  return [...text.matchAll(NUMBER)].some((m) => {
    const mark = markBeside(text.slice(0, m.index), text.slice(m.index + m[0].length), marks);
    return mark !== undefined && !marks.own(mark);
  });
}

/**
 * The whole text of an amount field → the amount: a number as `parseAmountInput` reads it, with or without the sign,
 * code or usual word of the field's own currency («12,50 €», «1 250,00 грн»). A number with another currency is the
 * «currency» problem: it is never taken for the field's.
 */
export function readAmountText(text: string, locale: Locale, places: number, currency: string): ParsedAmount {
  const trimmed = text.trim();
  const plain = parseAmountInput(trimmed, locale, places);
  if (plain.problem !== "invalid") return plain;
  const marks = marksOf(currency);
  const rest = withoutOwnMark(trimmed, marks);
  if (rest !== null) {
    const parsed = readNumber(rest, locale, places);
    if (parsed.problem !== "invalid" && parsed.value !== null) return parsed;
    if (parsed.problem === "places") return parsed;
  }
  return hasOtherCurrency(trimmed, marks) ? { value: null, problem: "currency" } : plain;
}

export type PastedAmount = { kind: "taken"; value: string } | { kind: "none" } | { kind: "currency" };

/**
 * The one amount of a longer pasted text («Сума 1 250,00 грн, договір № 48» → 1250.00). A number is an amount only
 * with a clear sign: the field's currency beside it, or the decimals of money. Two different ones, or none: nothing
 * is guessed. Null: the paste needs no help (a number, one amount of the field's currency, or no digits at all).
 */
export function findAmountInPaste(
  pasted: string,
  locale: Locale,
  places: number,
  currency: string,
): PastedAmount | null {
  const text = pasted.replace(/[\r\n\t]+/g, " ").trim();
  if (!/\d/.test(text) || /^[-\u2212]?[\d\s.,\u00a0\u202f]+$/.test(text)) return null;
  const whole = readAmountText(text, locale, places, currency);
  if (whole.problem === null || whole.problem === "places") return null;
  const marks = marksOf(currency);
  const found = new Set<string>();
  let other = false;
  let marked = false;
  for (const m of text.matchAll(NUMBER)) {
    const before = text.slice(0, m.index);
    const after = text.slice(m.index + m[0].length);
    if (/^\s*%/.test(after)) continue;
    const mark = markBeside(before, after, marks);
    if (mark !== undefined && !marks.own(mark)) {
      other = true;
      continue;
    }
    const money = places > 0 && new RegExp(`[.,]\\d{${places}}$`).test(m[0]);
    if (mark === undefined && !money) continue;
    const sign = /(?:^|\s)[-\u2212](?:\p{Sc}\s?)?$/u.test(before) ? "-" : "";
    const value = readNumber(`${sign}${m[0]}`, locale, places).value;
    if (value === null) {
      // A date («12.05.2026») is no amount; «1,234 €» is one that cannot be read.
      if (mark !== undefined) found.add("?");
      continue;
    }
    // «№ 48 250,00»: the number of a document and the amount cannot be told apart.
    found.add(/[№#]\s*$/.test(before) && /\s/.test(m[0]) ? "?" : value);
    marked ||= mark !== undefined;
  }
  if (other && !marked) return { kind: "currency" };
  const [value] = found;
  return found.size === 1 && value !== undefined && value !== "?"
    ? { kind: "taken", value }
    : { kind: "none" };
}
