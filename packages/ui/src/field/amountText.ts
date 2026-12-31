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
  PLN: ["zł", "зл", "злотий", "злоті", "злотих", "zloty"],
  CHF: ["Fr", "франк", "франки", "франків"],
  CZK: ["Kč", "крона", "крони", "крон"],
  SEK: ["kr", "крона", "крони", "крон"],
  NOK: ["kr", "крона", "крони", "крон"],
  DKK: ["kr", "крона", "крони", "крон"],
  RON: ["лей", "леї", "леїв", "lei"],
  RUB: ["₽", "руб", "рубль", "рубля", "рублі", "рублів", "рублей"],
  BGN: ["лв", "лев", "леви", "левів"],
  HUF: ["Ft", "форинт", "форинти", "форинтів", "forint"],
  KZT: ["₸", "тенге"],
  GEL: ["лари"],
  TRY: ["ліра", "ліри", "лір", "lira"],
  JPY: ["єна", "єни", "єн", "yen"],
  CNY: ["юань", "юані", "юанів", "yuan"],
  INR: ["рупія", "рупії", "рупій"],
  ILS: ["шекель", "шекелі", "шекелів"],
  AED: ["дирхам", "дирхами", "дирхамів"],
  CAD: ["C$", "CA$"],
  AUD: ["A$", "AU$"],
  HKD: ["HK$"],
  BRL: ["R$"],
};
const SYMBOLS = ["€", "$", "US$", "£", "¥", "₴", "₽", "₺", "₹", "₩", "₪", "zł", "Kč"];
const FORMS = ["one", "few", "many", "other"] as const;

function wordsOf(currency: string): string[] {
  const words = [currency, ...(USUAL[currency] ?? [])];
  for (const locale of ["uk", "en"] as const) {
    // «USDT» has no symbol of its own, and `Intl` takes three letters only.
    if (currency.length === 3) words.push(currencySymbolOf(locale, currency));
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
  /** The field has a currency of its own. */
  one: boolean;
}

/** A field with no currency of its own (a «from–to» filter) takes a number written with any. */
function marksOf(currency: string | null): Marks {
  const own = currency === null ? [] : wordsOf(currency);
  const all = new Set([...own, ...SYMBOLS, ...Object.keys(USUAL).flatMap(wordsOf)]);
  const words = [...all].sort((a, b) => b.length - a.length).map(pattern);
  const lower = new Set(own.map((w) => w.toLowerCase()));
  return {
    // Any other ISO code is written in capitals («SEK»); «all» and «top» are words, not currencies.
    // A currency sign we do not list («₾», «฿») is still a sign of another currency.
    any: `(?:${words.join("|")}|\\p{Sc})`,
    own: (mark) => currency === null || lower.has(mark.toLowerCase()),
    one: currency !== null,
  };
}

/** A hyphen, a figure or en dash, or the minus sign. */
const MINUS = "[-\\u2012\\u2013\\u2212]";

/**
 * The currency beside a number: before or after it, or undefined. A shared sign is narrowed by what stands with it:
 * «$100 CAD», «CAD $100» and «NZ$100» are not US dollars, so a mark that is not the field's own wins. A code in small
 * letters («100,00 sek») counts only when the field's own mark is not beside the number: «all» is also a word.
 */
function markBeside(before: string, after: string, marks: Marks): string | undefined {
  const next = new RegExp(`^\\s*(${marks.any})`, "iu").exec(after);
  const prev = new RegExp(`(${marks.any})\\.?\\s*${MINUS}?$`, "iu").exec(before);
  const restAfter = next ? after.slice(next[0].length) : after;
  const restBefore = prev ? before.slice(0, prev.index) : before;
  const beside = [next?.[1], prev?.[1]].filter((mark) => mark !== undefined);
  const own = beside.some((mark) => marks.own(mark));
  const codes = [
    /^\s*([A-Za-z]{3,4})(?!\p{L})/u.exec(restAfter)?.[1],
    /(?<!\p{L})([A-Za-z]{3,4})\s*$/u.exec(restBefore)?.[1],
  ].filter(
    (code) =>
      code !== undefined &&
      isCurrencyCode(code.toUpperCase()) &&
      (code === code.toUpperCase() || (marks.one && !own && code === code.toLowerCase())),
  );
  const prefix = prev?.[1]?.startsWith("$") ? /(?<!\p{L})[A-Z]{1,3}$/u.exec(restBefore)?.[0] : undefined;
  const found = [...beside, ...codes, ...(prefix === undefined ? [] : [`${prefix}$`])];
  return found.find((mark) => mark !== undefined && !marks.own(mark)) ?? found[0];
}

/** «1'250», the Swiss grouping, with U+0027, U+2019 or U+02BC. */
const APOSTROPHES = "'\u2019\u02bc";
const APOSTROPHE_GROUPED = new RegExp(`^\\D*\\d{1,3}(?:[${APOSTROPHES}]\\d{3})+(?:[.,]\\d+)?\\D*$`);
/** The same with decimals and nothing else: an amount even without its currency. */
const APOSTROPHE_AMOUNT = new RegExp(`^${MINUS}?\\d{1,3}(?:[${APOSTROPHES}]\\d{3})+[.,]\\d+$`);

/** The number of an amount: as the language writes it, or «1.250,00» / «1,250.00», which have one meaning. */
function readNumber(text: string, locale: Locale, places: number): ParsedAmount {
  const ungrouped = APOSTROPHE_GROUPED.test(text)
    ? text.replace(new RegExp(`[${APOSTROPHES}]`, "g"), "")
    : text;
  const plain = ungrouped.replace(/\s/g, "").replace(new RegExp(MINUS, "g"), "-");
  // «1.250», «$1,250» in Ukrainian: 1250 or 1,25? Never cut. «1,250» in English is grouping and stays 1250.
  const lone = /^-?\d{1,3}([.,])\d{3}$/.exec(plain);
  if (places < 3 && lone && !(lone[1] === "," && locale === "en")) return { value: null, problem: "places" };
  const parsed = parseAmountInput(ungrouped, locale, places);
  if (parsed.problem !== "invalid") return parsed;
  const m =
    /^(-?\d{1,3}(?:\.\d{3})+|-?\d+),(\d{1,2})$/.exec(plain) ??
    /^(-?\d{1,3}(?:,\d{3})+)\.(\d{1,2})$/.exec(plain);
  if (!m) return parsed;
  const whole = (m[1] ?? "").replace(/[.,]/g, "");
  return parseAmountInput(`${whole}.${m[2] ?? ""}`, "uk", places);
}

/** The text without one currency mark of its own at the start or the end, or null when it has none there. */
function withoutOwnMark(text: string, marks: Marks): string | null {
  const sign = new RegExp(`^${MINUS}`).test(text) ? "-" : "";
  let rest = text.slice(sign.length).trim();
  let stripped = false;
  for (const [edge, at] of [
    [`^(${marks.any})\\.?\\s*`, "start"],
    [`\\s*(${marks.any})\\.?$`, "end"],
  ] as const) {
    const m = new RegExp(edge, "iu").exec(rest);
    if (m && marks.own(m[1] ?? "")) {
      // «$.50» is 0.50, never 50: the point after a sign is the number's. «Fr.50» may be either: not read.
      // Only a point after the mark: the point of «р.» itself is not the number's.
      if (at === "start" && m[0] === `${m[1] ?? ""}.` && /^\d/.test(rest.slice(m[0].length))) {
        if (!/\p{L}$/u.test(m[1] ?? "")) m[0] = m[0].slice(0, -1);
        else if (/^\d{1,2}$/.test(rest.slice(m[0].length))) return null;
      }
      rest = at === "start" ? rest.slice(m[0].length) : rest.slice(0, m.index);
      stripped = true;
    }
  }
  return stripped ? `${sign}${rest}` : null;
}

const NUMBER =
  /(?<![\d.,])(?:\d{1,3}(?:[ \u00a0\u202f'\u2019\u02bc]\d{3})+(?![\d])(?:[.,]\d+)?|\d+(?:[.,]\d+)*)/g;
/**
 * A digit, the space after it and a number; with a line or column break in that space these are two cells, never one
 * grouped number. The space is one run, so the search stays linear.
 */
const CELLS = /(\d[.,]?)(\s+)(?=[-+\u2212]?[.,]?\d)/g;
const BREAKS = /[\r\n\t\v\f\u2028\u2029]+/;

const hasCells = (text: string) => [...text.matchAll(CELLS)].some((m) => BREAKS.test(m[2] ?? ""));

/**
 * A refused paste as the field keeps it: one line, with two cells still apart, so it is never re-read as one number.
 * A calculator field passes its own `apart`: « / » would divide there.
 */
export const oneLine = (pasted: string, apart = " / ") =>
  pasted
    .trim()
    .replace(CELLS, (_, digit: string, space: string) => digit + space.replace(BREAKS, apart))
    .replace(/[\r\n\t\v\f\u2028\u2029]+/g, " ");

/** «31.12» may be the 31st of December. */
const DAY_MONTH = /^(?:0?[1-9]|[12]\d|3[01])\.(?:0[1-9]|1[0-2])$/;
/** A longer paste is not searched: the search grows with the square of its length and would freeze the page. */
const LONGEST = 2000;

/**
 * Whether the number is only a part of what is written there: «1.25M», «2,50 млн», a range «100-200 €», or digits
 * joined by a mark the number does not take in («12'5»).
 */
function isPart(before: string, after: string, marks: Marks): boolean {
  const mark = `(?:${marks.any}|\\p{Sc})`;
  const scaled = `^(?:[kmbкм](?!\\p{L})|(?:\\s?${mark}\\.?)?\\s*(?:тис|тисяч\\p{L}*|млн|мільйон\\p{L}*|млрд|мільярд\\p{L}*|mln|bn|thousand|million|billion)(?!\\p{L}))`;
  // A dash between two numbers. «1234 -12,50», a space before it only, is a minus.
  const dash = "(?:\\s*[-\\u2012-\\u2014\\u2212]\\s+|[-\\u2012-\\u2014\\u2212])";
  const tail = `(?:${mark}\\s?)?`;
  // «€1.25 M», «1,25 Mio. €»: after a space only capitals and full forms, for «к» and «м» are also words.
  const spaced = `^(?:\\s?${mark}\\.?)?\\s*(?:[KMB]|k|MM|MIO|MIL|MRD|BLN|[Mm]io|[Mm]il|[Mm]rd|[Bb]ln|[Tt]n|трлн|трильйон\\p{L}*|trillion)(?!\\p{L})`;
  // «10/20», «100…200», «100..200», «1·250», a zero-width space; «12:30» only without spaces, for «Сума: 100».
  const joint = "(?:\\s*(?:[/~]|…|\\.{2,})\\s*|[:·×\\u200b\\u200c\\u200d\\u2060])";
  // A minus the parser does not read: an em or full-width dash before the number, or any dash after it.
  const before1 = `(?<![\\p{L}\\d])[\\u2010\\u2011\\u2014\\u2015\\u2e3a\\ufe58\\ufe63\\uff0d](?:${mark}\\s?)?$`;
  const trailing = `^(?:\\s?${mark}\\.?)?(?:[-\\u2012-\\u2015\\u2212](?![\\p{L}\\d])|\\s*[-\\u2012-\\u2015\\u2212]\\s*$)`;
  return (
    new RegExp(`\\d(?:\\s?${mark}\\.?)?${joint}${tail}$`, "iu").test(before) ||
    new RegExp(`^(?:\\s?${mark}\\.?)?${joint}${tail}\\d`, "iu").test(after) ||
    new RegExp(before1, "iu").test(before) ||
    new RegExp(trailing, "iu").test(after) ||
    new RegExp(scaled, "iu").test(after) ||
    new RegExp(spaced, "u").test(after) ||
    new RegExp(`\\d(?:\\s?${mark}\\.?)?${dash}${tail}$`, "iu").test(before) ||
    // Not a percent and not a full date after the dash.
    new RegExp(
      `^(?:\\s?${mark}\\.?)?${dash}${tail}(?!\\d{1,2}\\.\\d{2}\\.\\d{2})(?![\\d.,]*\\s*%)\\d`,
      "iu",
    ).test(after) ||
    new RegExp(`\\d[${APOSTROPHES}\\u2018\\u2032\`´]$`).test(before) ||
    new RegExp(`^[${APOSTROPHES}\\u2018\\u2032\`´]\\d`).test(after)
  );
}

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
export function readAmountText(
  text: string,
  locale: Locale,
  places: number,
  currency: string | null,
): ParsedAmount {
  const trimmed = text.trim();
  const plain = parseAmountInput(trimmed, locale, places);
  if (plain.problem !== "invalid" || trimmed.length > LONGEST) return plain;
  if (APOSTROPHE_AMOUNT.test(trimmed)) return readNumber(trimmed, locale, places);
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
  currency: string | null,
): PastedAmount | null {
  // Every space is one the number pattern knows; two lines or columns are never one grouped number.
  const text = pasted
    .replace(/[\r\n\t\v\f\u2028\u2029]+/g, "  ")
    .replace(/\s/g, " ")
    .trim();
  if (!/\d/.test(text)) return null;
  // Pasted as it is, two cells would be read as one number: nothing is taken instead.
  const asIs: PastedAmount | null = hasCells(pasted.trim()) ? { kind: "none" } : null;
  if (/^[-\u2212]?[\d\s.,]+$/.test(text)) return asIs;
  if (pasted.length > LONGEST) return { kind: "none" };
  const whole = readAmountText(text, locale, places, currency);
  if (whole.problem === null || whole.problem === "places") return asIs;
  const marks = marksOf(currency);
  const found = new Set<string>();
  /** Amounts in brackets, the accounting way to write a minus. */
  const bracketed: string[] = [];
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
    if (mark === undefined && (!money || DAY_MONTH.test(m[0]))) continue;
    if (isPart(before, after, marks)) {
      found.add("?");
      continue;
    }
    // A minus, also before the currency («€-12,50»); a dash right after a letter or digit is none. A spaced
    // hyphen or en dash is punctuation, the minus sign itself is a minus.
    const minus = `(?<![\\p{L}\\d])(?:[-\\u2012\\u2013]|\\u2212\\s*)(?:(?:${marks.any})\\s?)?$`;
    const sign = new RegExp(minus, "iu").test(before) ? "-" : "";
    const value = readNumber(`${sign}${m[0]}`, locale, places).value;
    if (value === null) {
      // A date («12.05.2026») is no amount; «1,234 €» is one that cannot be read.
      if (mark !== undefined) found.add("?");
      continue;
    }
    // «№ 48 250,00»: the number of a document and the amount cannot be told apart.
    const unsure = /[№#]\s*$/.test(before) && /\s/.test(m[0]);
    const inBrackets =
      new RegExp(`\\(\\s*(?:(?:${marks.any})\\.?\\s?)?$`, "iu").test(before) &&
      new RegExp(`^(?:\\s?(?:${marks.any})\\.?)?\\s*\\)`, "iu").test(after);
    if (inBrackets) bracketed.push(value);
    else found.add(unsure ? "?" : value);
    marked ||= mark !== undefined;
  }
  if (other && !marked) return { kind: "currency" };
  // «1 250,00 грн (1 250,00)» repeats the amount; «($100.00)» alone may be a minus and is not taken.
  if (bracketed.some((value) => !found.has(value))) found.add("?");
  const [value] = found;
  return found.size === 1 && value !== undefined && value !== "?"
    ? { kind: "taken", value }
    : { kind: "none" };
}
