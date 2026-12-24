/**
 * Reading one cell as a date or as a number under one hypothesis (IMP-06@PoC FR 8, FR 11, FR 12): the hypotheses are
 * compared by how many cells each can read, and the reading is the live example of a hypothesis. Pure: no clock (FR 9)
 * — a two-digit year is shown as 20YY here; the window of FR 10 needs the server's date and is applied when rows are
 * read. Numbers stay text: never a float (IMP-02@PoC FR 6).
 */
import {
  buddhistYear,
  eraYear,
  hijriToIso,
  jalaliToIso,
  minguoYear,
  yearCalendar,
  type CalendarName,
} from "./calendars.ts";
import { currencyInfo, isCurrencyCode } from "@willowsum/domain-kernel";
import { monthNumber } from "./month-names.ts";

export const DATE_ORDERS = ["dmy", "mdy", "ymd"] as const;
export type DateOrder = (typeof DATE_ORDERS)[number];

export interface DateCell {
  /** The three numbers in the order printed, and how many digits each had. */
  readonly parts: readonly [string, string, string];
  readonly separator: string;
  /** «HH:mm», «HH:mm:ss» or null. */
  readonly time: "HH:mm" | "HH:mm:ss" | null;
  /**
   * IMP-06 FR 10: a date printed in a calendar notation of the file (CJK, Korean, Vietnamese words, a Japanese era, Minguo):
   * `parts` are already the Gregorian year, month and day, in the order year-month-day, and the reading is converted.
   */
  readonly calendar?: CalendarName;
  /**
   * A month printed by name: `parts` are the day, the month and the year, and the reading is the same under every order.
   */
  readonly named?: true;
  /** «20260301»: year, month and day by position; it tells nothing of the order of another date column. */
  readonly compact?: true;
}

/** The zero digit of each script whose ten digits follow it (IMP-06 FR 11): Arabic-Indic, Persian, N'Ko, Devanagari… */
const ZERO_DIGITS = [
  0x0660, 0x06f0, 0x07c0, 0x0966, 0x09e6, 0x0a66, 0x0ae6, 0x0b66, 0x0be6, 0x0c66, 0x0ce6, 0x0d66, 0x0e50,
  0x0ed0, 0x0f20, 0x1040, 0x17e0, 0x1810, 0xff10,
] as const;
const NON_LATIN_DIGIT =
  /[\u0660-\u0669\u06f0-\u06f9\u07c0-\u07c9\u0966-\u096f\u09e6-\u09ef\u0a66-\u0a6f\u0ae6-\u0aef\u0b66-\u0b6f\u0be6-\u0bef\u0c66-\u0c6f\u0ce6-\u0cef\u0d66-\u0d6f\u0e50-\u0e59\u0ed0-\u0ed9\u0f20-\u0f29\u1040-\u1049\u17e0-\u17e9\u1810-\u1819\uff10-\uff19]/g;

/**
 * IMP-06 FR 11: the Latin form of a cell that is read as a number or a date — non-Latin digits become 0–9, the Arabic
 * decimal («٫») and thousands («٬») separators become «.» and «,». A text cell is never passed through this: only the
 * readers below use it.
 */
export function latinDigits(cell: string): string {
  return cell
    .replace(NON_LATIN_DIGIT, (c) => {
      const code = c.charCodeAt(0);
      const zero = ZERO_DIGITS.filter((z) => z <= code).pop()!;
      return String(code - zero);
    })
    .replace(/\u066b/g, ".")
    .replace(/\u066c/g, ",");
}

/**
 * A time after a date (IMP-06@main-flows FR 1): 24 or 12 hours, fractions of a second, «Z» or an offset. Only the date is
 * read, as it is written: an offset never shifts it to another day.
 */
const CLOCK =
  "(?:(?:,\\s*|\\s+|T)(\\d{1,2}):(\\d{2})(:\\d{2})?(?:[.,]\\d{1,9})?(?:\\s*[ap]\\.?m\\.?)?(?:\\s*(?:Z|[+-]\\d{2}:?\\d{2}))?)?";
/** «р.», the Ukrainian «year» after a date. */
const YEAR_MARK = "(?:\\s*р\\.?)?";
const DATE = new RegExp(`^(\\d{1,4})([./-])(\\d{1,2})\\2(\\d{1,4})${YEAR_MARK}${CLOCK}$`, "iu");
/** «01 Mar 2026», «1 бер. 2026 р.», «01-Mar-2026», «14-Oct-26». */
const DAY_MONTH = new RegExp(
  `^(\\d{1,2})(?:st|nd|rd|th)?[\\s-]+(\\p{L}+)\\.?[\\s,-]+(\\d{4}|\\d{2})${YEAR_MARK}${CLOCK}$`,
  "iu",
);
/** «Mar 1, 2026»; a two-digit year only after a comma («Oct 14, 26»: «May 5 10» is text). */
const MONTH_DAY = new RegExp(
  `^(\\p{L}+)\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(?=\\d{4})|,\\s*(?=\\d{2}(?!\\d)))(\\d{4}|\\d{2})${CLOCK}$`,
  "iu",
);
/** «20260301»: a date only where the whole column is one (`isCompactDateColumn`). */
const COMPACT = /^((?:19[7-9]|20\d)\d)(\d{2})(\d{2})$/;

/** A date with the month by name, or null. */
function namedCell(text: string): DateCell | null {
  const dayFirst = DAY_MONTH.exec(text);
  const m = dayFirst ?? MONTH_DAY.exec(text);
  if (!m) return null;
  const month = monthNumber(m[dayFirst ? 2 : 1]!);
  if (month === null) return null;
  return {
    parts: [m[dayFirst ? 1 : 2]!, String(month), m[3]!],
    separator: " ",
    time: timeOf(m[4], m[6]),
    named: true,
  };
}

/** Characters of a cell that can be a date or a number: a longer cell is text. It bounds what a reading and an example
 * carry out of the worker, and the work of the patterns below. */
export const VALUE_CELL_CHARS = 64;

const TIME = "(?:[ T](\\d{1,2}):(\\d{2})(:\\d{2})?)?";
const CJK = new RegExp(`^(\\d{4})\\s*年\\s*(\\d{1,2})\\s*月\\s*(\\d{1,2})\\s*日?${TIME}$`, "u");
const KOREAN = new RegExp(`^(\\d{4})\\s*년\\s*(\\d{1,2})\\s*월\\s*(\\d{1,2})\\s*일?${TIME}$`, "u");
const VIETNAMESE = new RegExp(
  `^(?:ngày\\s+)?(\\d{1,2})\\s+tháng\\s+(\\d{1,2})\\s+năm\\s+(\\d{4})${TIME}$`,
  "iu",
);
const MINGUO = new RegExp(
  `^(?:民國|民国)\\s*(\\d{1,3})\\s*(?:年|[./-])\\s*(\\d{1,2})\\s*(?:月|[./-])\\s*(\\d{1,2})\\s*日?${TIME}$`,
  "u",
);
const ERA_KANJI = new RegExp(
  `^(令和|平成|昭和|大正|明治)\\s*(元|\\d{1,2})\\s*年\\s*(\\d{1,2})\\s*月\\s*(\\d{1,2})\\s*日?${TIME}$`,
  "u",
);
const ERA_LETTER = new RegExp(`^([RHSTM])\\s?(\\d{1,2})([./-])(\\d{1,2})\\3(\\d{1,2})${TIME}$`);

function timeOf(h: string | undefined, sec: string | undefined): DateCell["time"] {
  return h === undefined ? null : sec === undefined ? "HH:mm" : "HH:mm:ss";
}

/** A date printed with calendar words or an era (FR 10): the cell with the Gregorian year, month and day, or null. */
function notationCell(text: string): DateCell | null {
  const make = (calendar: CalendarName, y: number | null, mo: string, d: string, h?: string, sec?: string) =>
    y === null
      ? null
      : {
          parts: [String(y), mo, d] as [string, string, string],
          separator: "-",
          time: timeOf(h, sec),
          calendar,
        };
  let m: RegExpExecArray | null;
  if ((m = CJK.exec(text))) return make("cjk", Number(m[1]), m[2]!, m[3]!, m[4], m[6]);
  if ((m = KOREAN.exec(text))) return make("korean", Number(m[1]), m[2]!, m[3]!, m[4], m[6]);
  if ((m = VIETNAMESE.exec(text))) return make("vietnamese", Number(m[3]), m[2]!, m[1]!, m[4], m[6]);
  if ((m = MINGUO.exec(text))) return make("minguo", minguoYear(Number(m[1])), m[2]!, m[3]!, m[4], m[6]);
  if ((m = ERA_KANJI.exec(text)))
    return make("japanese", eraYear(m[1]!, m[2] === "元" ? 1 : Number(m[2])), m[3]!, m[4]!, m[5], m[7]);
  if ((m = ERA_LETTER.exec(text)))
    return make("japanese", eraYear(m[1]!, Number(m[2])), m[4]!, m[5]!, m[6], m[8]);
  return null;
}

/** `compact` also reads «20260301»: set it only for a column `isCompactDateColumn` accepts. */
export function dateCell(cell: string, options: { readonly compact?: boolean } = {}): DateCell | null {
  const text = latinDigits(cell.trim());
  if (text.length > VALUE_CELL_CHARS) return null;
  const m = DATE.exec(text);
  if (m) return { parts: [m[1]!, m[3]!, m[4]!], separator: m[2]!, time: timeOf(m[5], m[7]) };
  const compact = options.compact ? COMPACT.exec(text) : null;
  if (compact)
    return { parts: [compact[1]!, compact[2]!, compact[3]!], separator: "", time: null, compact: true };
  return namedCell(text) ?? notationCell(text);
}

/** A month by name beside a two-digit year («14-Oct-26»): text such as «5 May 10» reads so too. */
export const isShortNamedDate = (cell: DateCell): boolean =>
  cell.named === true && cell.parts[2].length === 2;

/**
 * The date test for the cells of one column, the empty ones included: a month name with a two-digit year is a date under
 * a date's header (`dateHeader`); under any other or none only where at least half of the cells are filled and dates are
 * at least 4/5 of the filled, so «5 May 10» in descriptions or a rare note makes no date column (IMP-06@PoC FR 10).
 */
export function columnDateTest(
  cells: readonly string[],
  options: { readonly compact?: boolean; readonly dateHeader?: boolean } = {},
): (cell: string) => boolean {
  const filled = cells.filter((c) => c.trim() !== "");
  const mostly =
    options.dateHeader === true ||
    (filled.length * 2 >= cells.length &&
      filled.filter((c) => dateCell(c, options) !== null).length * 5 >= filled.length * 4);
  return (cell) => {
    const d = dateCell(cell, options);
    return d !== null && (mostly || !isShortNamedDate(d));
  };
}

/**
 * Every filled cell of the column is an 8-digit calendar date of 1970–2099. One cell that is not leaves the column as
 * numbers, so amounts and ids of eight digits are not taken for dates.
 */
export function isCompactDateColumn(cells: readonly string[]): boolean {
  const filled = cells.filter((c) => c.trim() !== "");
  return (
    filled.length > 0 &&
    filled.every((c) => {
      const m = COMPACT.exec(latinDigits(c.trim()));
      return m !== null && isoDate(m[1]!, m[2]!, m[3]!) !== null;
    })
  );
}

const DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isoDate(year: string, month: string, day: string): string | null {
  if (year.length !== 2 && year.length !== 4) return null;
  const y = year.length === 2 ? 2000 + Number(year) : Number(year);
  const mo = Number(month);
  const d = Number(day);
  if (mo < 1 || mo > 12 || d < 1) return null;
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  if (d > (mo === 2 && !leap ? 28 : DAYS[mo - 1]!)) return null;
  return `${String(y).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** The year, month and day (as printed) the cell reads as under `order`, or null when its widths do not fit. */
function partsUnder(cell: DateCell, order: DateOrder): readonly [string, string, string] | null {
  const [a, b, c] = cell.parts;
  if (cell.calendar !== undefined) return [a, b, c];
  if (cell.named) return [c, b, a];
  if (order === "ymd") return a.length === 4 ? [a, b, c] : null;
  if (a.length > 2 || b.length > 2) return null;
  return order === "dmy" ? [c, b, a] : [c, a, b];
}

/** A date read in the calendar the year belongs to: Hijri, Persian (Jalali) or Buddhist (IMP-06 FR 10). */
export interface ReadDate {
  readonly iso: string;
  /** The calendar the cell was converted from; null — a Gregorian date. */
  readonly calendar: CalendarName | null;
}

/**
 * The date the cell reads as under `order` with its calendar (IMP-06 FR 10). `locale` is the file's locale (a BCP 47
 * tag) and settles a year both the Persian and the Hijri calendar have; without it that year is not converted and the
 * cell reads as nothing. Null when the cell cannot be read so.
 */
export function readDateIn(cell: DateCell, order: DateOrder, locale?: string): ReadDate | null {
  const p = partsUnder(cell, order);
  if (p === null) return null;
  const [y, mo, d] = p;
  if (cell.calendar === undefined && y.length === 4) {
    const year = Number(y);
    const calendar = yearCalendar(year, locale);
    if (calendar === "ambiguous") return null;
    if (calendar === "hijri" || calendar === "jalali") {
      const iso = (calendar === "hijri" ? hijriToIso : jalaliToIso)(year, Number(mo), Number(d));
      return iso === null ? null : { iso, calendar };
    }
    if (calendar === "buddhist") {
      const iso = isoDate(String(buddhistYear(year)), mo, d);
      return iso === null ? null : { iso, calendar };
    }
  }
  const iso = isoDate(y, mo, d);
  return iso === null ? null : { iso, calendar: cell.calendar ?? null };
}

/** The ISO date (YYYY-MM-DD) the cell reads as under `order`, or null when it cannot be read so. */
export function readDate(cell: DateCell, order: DateOrder, locale?: string): string | null {
  return readDateIn(cell, order, locale)?.iso ?? null;
}

/** True when the year of the cell belongs to the Persian or the Hijri calendar and the locale does not tell which. */
export function isCalendarAmbiguous(cell: DateCell, locale?: string): boolean {
  const year = cell.parts[0].length === 4 ? cell.parts[0] : cell.parts[2].length === 4 ? cell.parts[2] : null;
  return cell.calendar === undefined && year !== null && yearCalendar(Number(year), locale) === "ambiguous";
}

/** The recipe's `dates.format` for the order and the widths seen in a column, e.g. «DD.MM.YYYY HH:mm». */
export function dateFormatLabel(cells: readonly DateCell[], order: DateOrder): string {
  const first = cells[0]!;
  const short = [0, 1, 2].map((i) => cells.some((c) => c.parts[i]!.length === 1));
  const twoDigitYear = cells.every((c) => c.parts[order === "ymd" ? 0 : 2]!.length === 2);
  const year = twoDigitYear ? "YY" : "YYYY";
  const tokens: Record<"d" | "m" | "y", string> = {
    d: "",
    m: "",
    y: year,
  };
  const letters = order.split("") as ("d" | "m" | "y")[];
  letters.forEach((letter, i) => {
    if (letter === "d") tokens.d = short[i] ? "D" : "DD";
    if (letter === "m") tokens.m = short[i] ? "M" : "MM";
  });
  const date = letters.map((l) => tokens[l]).join(first.separator);
  return first.time ? `${date} ${first.time}` : date;
}

/** A number cell: the sign or parentheses, and the digits with their separators. */
export interface NumberCell {
  readonly negative: boolean;
  readonly body: string;
}

const CURRENCY_MARK =
  /^([A-Za-z]{3,4}|[₴$€£¥₹]|zł|грн\.?|kr\.?)\s*|\s*([A-Za-z]{3,4}|[₴$€£¥₹]|zł|грн\.?|kr\.?)$/giu;

/** Codes read in any case: no one of them is a word. Any other code is a mark only as printed, in capitals. */
const ANY_CASE_CODES: ReadonlySet<string> = new Set(["UAH", "USD", "EUR", "GBP", "PLN", "CHF"]);
/** Codes no longer current that statements still print (IMP-02 FR 10). */
const OLD_CODES: ReadonlySet<string> = new Set(["RUR", "HRK", "BGN", "ANG"]);

/**
 * Whether a mark beside digits is a currency's: a symbol or a code the engine knows. «Visa 4321», «ATM 1234» and
 * «Acc 3» are text, never the numbers 4321, 1234 and 3.
 */
function isMark(mark: string): boolean {
  if (!/^[A-Za-z]{3,4}$/.test(mark)) return true;
  const code = mark.toUpperCase();
  return ANY_CASE_CODES.has(code) || (mark === code && (isCurrencyCode(code) || OLD_CODES.has(code)));
}
const unmarked = (text: string): string =>
  text.replace(CURRENCY_MARK, (whole, lead: string | undefined, tail: string | undefined) =>
    isMark((lead ?? tail)!) ? "" : whole,
  );
const NUMBER = /^([-+−–]?)\s*(\(?)\s*(\d[\d\s\u00a0\u202f.,'’]*\d|\d)\s*(\)?)\s*(-?)$/u;

export function numberCell(cell: string): NumberCell | null {
  const text = latinDigits(cell.trim());
  if (text.length > VALUE_CELL_CHARS) return null;
  // #2290: «-₹450.00» prints the sign before the rupee's own.
  const m = NUMBER.exec(unmarked(text.replace(/^([-+−–])\s*₹\s*/u, "$1")));
  if (!m) return null;
  if ((m[2] === "(") !== (m[4] === ")")) return null;
  return {
    negative: m[1] === "-" || m[1] === "−" || m[1] === "–" || m[2] === "(" || m[5] === "-",
    body: m[3]!.replace(/[\u00a0\u202f]/g, " ").replace(/’/g, "'"),
  };
}

/**
 * #2287: Indian grouping («1,25,000», «12,34,567.00»): one or two digits, groups of two, the last of three, commas only.
 */
const INDIAN_GROUPS = /^\d{1,2}(?:,\d{2})+,\d{3}$/;

/**
 * #2287: whether a cell of a debit or credit side holds no sum: empty, a zero, «nil», or signs alone («$ -»). The empty
 * marks of BUD-21 FR 29 («-», «—», «N/A») are blanked before the rows are read. Any other cell that does not read is a
 * sum that was not understood, never a zero: also a long run of «#» (a value the sheet cut) and a cell too long for a
 * number (`CURRENCY_MARK` is not run on it: a long run of spaces costs it quadratic time).
 */
export function holdsNoSum(cell: string): boolean {
  const text = cell.trim();
  if (text.length > VALUE_CELL_CHARS) return false;
  const rest = unmarked(latinDigits(text)).trim();
  return /^nil$/i.test(rest) || /^(?:[^\p{L}\p{N}#]|0)*$/u.test(rest);
}

export type DecimalSeparator = "." | ",";
export type ThousandsSeparator = "," | "." | " " | "'" | "none";

export interface NumberReading {
  /** The value as a plain decimal text: «-1234.5». */
  readonly value: string;
  readonly thousands: ThousandsSeparator;
  /** True when the decimal separator was not seen (the cell is an integer under this hypothesis). */
  readonly integer: boolean;
}

/** The decimal text a number cell reads as when `decimal` is the decimal separator, or null when it cannot. */
export function readNumber(cell: NumberCell, decimal: DecimalSeparator): NumberReading | null {
  const pieces = cell.body.split(decimal);
  if (pieces.length > 2) return null;
  const [whole, fraction] = pieces as [string, string | undefined];
  if (fraction !== undefined && !/^\d{1,18}$/.test(fraction)) return null;
  let thousands: ThousandsSeparator = "none";
  let digits = whole;
  if (decimal === "." && INDIAN_GROUPS.test(whole)) {
    thousands = ",";
    digits = whole.replace(/,/g, "");
  } else if (!/^\d+$/.test(whole)) {
    const groups = whole.split(/[ ,.']/);
    const seps = new Set(whole.replace(/\d/g, ""));
    if (seps.size !== 1) return null;
    const sep = [...seps][0] as ThousandsSeparator;
    if (sep === decimal) return null;
    if (!/^\d{1,3}$/.test(groups[0]!) || groups.slice(1).some((g) => !/^\d{3}$/.test(g))) return null;
    thousands = sep;
    digits = groups.join("");
  }
  const int = digits.replace(/^0+(?=\d)/, "");
  const value = `${cell.negative ? "-" : ""}${int}${fraction === undefined ? "" : `.${fraction}`}`;
  return { value, thousands, integer: fraction === undefined };
}

/** «1,234» — a cell both decimal separators read, as an integer under one and with three decimals under the other. */
export function isAmbiguousInteger(cell: NumberCell): boolean {
  return /^\d{1,3}[.,]\d{3}$/.test(cell.body);
}

/** A currency an amount «1,234» can be a fraction in: three decimals or more, or not known. */
export function takesThreeDecimals(currency: string | null): boolean {
  if (currency === null || !isCurrencyCode(currency)) return true;
  const info = currencyInfo(currency);
  return info.kind === "crypto" || info.minorUnits >= 3;
}

/** A cell that reads as thousands with one mark and as three decimals with `mark`; «0,000» is zero with either. */
export function couldBeFraction(cell: string, mark: DecimalSeparator): boolean {
  const n = numberCell(cell);
  return n !== null && isAmbiguousInteger(n) && n.body.includes(mark) && /[1-9]/.test(n.body);
}

/** The recipe-facing label of a number format, e.g. «1 234,56». */
export function numberFormatLabel(decimal: DecimalSeparator, thousands: ThousandsSeparator): string {
  return `1${thousands === "none" ? "" : thousands}234${decimal}56`;
}
