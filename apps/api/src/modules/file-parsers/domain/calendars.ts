/**
 * Non-Gregorian calendars of a date cell (IMP-06@PoC v2 FR 10): the Persian (Jalali) and the Hijri calendar by their
 * year, the Buddhist (Thai) year, and the Minguo and Japanese-era years. Pure arithmetic and fixed tables: no clock, no
 * `Intl` (its calendar data changes with the runtime, and a statement read twice must read the same, FR 9).
 */
export type CalendarName =
  "hijri" | "jalali" | "buddhist" | "minguo" | "japanese" | "cjk" | "korean" | "vietnamese";

const DAY_MS = 86_400_000;
const epochDay = (y: number, m: number, d: number): number => Date.UTC(y, m - 1, d) / DAY_MS;
const isoOfDay = (days: number): string => new Date(days * DAY_MS).toISOString().slice(0, 10);

/** Hijri years of the Umm al-Qura table: 1343 (1924-08-02) … 1500 (ends 2077-11-16). */
export const HIJRI_TABLE = { first: 1343, last: 1500 } as const;
/** Persian years of the table: 1300 (1921-03-21) … 1419. */
export const JALALI_RANGE = { first: 1300, last: 1419 } as const;

/** One bit per month, 1 — thirty days, 0 — twenty-nine; twelve bits per year from 1343, as hexadecimal digits. */
const UMM_AL_QURA =
  "956acaba4bd25d92dc96d54daa5b52ba55b49b655729754b6a3752b6556aaab52bc95d4ada55caad69574ab94baa5b52b6a5752768b745b5555a95b49da4dd26e936aaad54db25d52da95b4aba55b49b64b715b4ab5a55d25e92ec96d4ae996b4aba93d49da4db2ab94baa5b52ba95b2ab5555c4bd23d91da95b4ab5a56d2b693b49b6556a9754b6a56caad555b29b92ba95d4ada55aaab595749764baa5b52b6a56e4db25b52b6a5ad2ae92f49764b6a56acad655d49da4dd16d955aa5b52da95b4ad5956ca6e4aea4f52b6956aaab54bd25d92ea96d4ada95b4aba55b29b54d6a97547693749b5556aa6b52b";
const HIJRI_START = epochDay(1924, 8, 2);

/** One bit per year from 1300: 1 — a leap year (366 days). Month lengths: 31 ×6, 30 ×5, then 29 or 30. */
const JALALI_LEAP =
  "100010000100010001000100010001000100010000100010001000100010001000100010000100010001000100010001000100010000100010001000";
const JALALI_START = epochDay(1921, 3, 21);

const nibble = (i: number): number => parseInt(UMM_AL_QURA[i >> 2]!, 16);
const longMonth = (year: number, month: number): boolean => {
  const bit = (year - HIJRI_TABLE.first) * 12 + (month - 1);
  return ((nibble(bit) >> (3 - (bit & 3))) & 1) === 1;
};

const inTable = (year: number): boolean => year >= HIJRI_TABLE.first && year <= HIJRI_TABLE.last;
const tabularLeap = (year: number): boolean => (11 * year + 14) % 30 < 11;

function hijriMonthLength(year: number, month: number): number {
  if (inTable(year)) return longMonth(year, month) ? 30 : 29;
  return month % 2 === 1 || (month === 12 && tabularLeap(year)) ? 30 : 29;
}

/** The ISO date of a Hijri date: the Umm al-Qura table for 1343–1500, the tabular civil calendar outside it; null for a day that is not there. */
export function hijriToIso(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || month < 1 || month > 12 || day < 1 || day > hijriMonthLength(year, month))
    return null;
  if (!inTable(year)) {
    // Tabular civil calendar (epoch: Friday 16 July 622 Julian, Julian day 1948440).
    const jdn =
      day + Math.ceil(29.5 * (month - 1)) + (year - 1) * 354 + Math.floor((3 + 11 * year) / 30) + 1_948_439;
    return isoOfDay(jdn - 2_440_588);
  }
  let days = HIJRI_START;
  for (let y = HIJRI_TABLE.first; y < year; y++)
    for (let m = 1; m <= 12; m++) days += longMonth(y, m) ? 30 : 29;
  for (let m = 1; m < month; m++) days += longMonth(year, m) ? 30 : 29;
  return isoOfDay(days + day - 1);
}

/** The ISO date of a Persian (Jalali) date of 1300–1419; null for a year outside the table or a day that is not there. */
export function jalaliToIso(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || year < JALALI_RANGE.first || year > JALALI_RANGE.last) return null;
  const leap = (y: number) => JALALI_LEAP[y - JALALI_RANGE.first] === "1";
  const length = month < 1 || month > 12 ? 0 : month <= 6 ? 31 : month <= 11 ? 30 : leap(year) ? 30 : 29;
  if (day < 1 || day > length) return null;
  let days = JALALI_START;
  for (let y = JALALI_RANGE.first; y < year; y++) days += leap(y) ? 366 : 365;
  days += month <= 7 ? (month - 1) * 31 : 6 * 31 + (month - 7) * 30;
  return isoOfDay(days + day - 1);
}

/** The first Gregorian year of each Japanese era (year 1 of the era). */
const ERAS: Readonly<Record<string, number>> = {
  令和: 2019,
  平成: 1989,
  昭和: 1926,
  大正: 1912,
  明治: 1868,
  R: 2019,
  H: 1989,
  S: 1926,
  T: 1912,
  M: 1868,
};

/** The Gregorian year of year `n` of a Japanese era, or null for an unknown era. */
export const eraYear = (era: string, n: number): number | null => {
  const start = ERAS[era];
  return start === undefined ? null : start + n - 1;
};

/** The Gregorian year of a Buddhist-era (Thai) year: 543 years ahead. */
export const buddhistYear = (year: number): number => year - 543;
/** The Gregorian year of a Minguo year: counted from 1912. */
export const minguoYear = (year: number): number => year + 1911;

/** The years read as the Buddhist era: far past any Gregorian year a statement holds. */
export const BUDDHIST_YEARS = { first: 2400, last: 2700 } as const;

/** The language of a locale tag («ar-SA» → «ar»), lower case. */
const language = (locale: string | undefined): string | null =>
  locale ? (locale.toLowerCase().split(/[-_]/)[0] ?? null) : null;

export type YearCalendar = "hijri" | "jalali" | "buddhist" | "ambiguous";

/**
 * The calendar a four-digit year belongs to, or null for a Gregorian one (FR 10). Persian 1300–1419 and Hijri
 * 1343–1500 overlap in 1343–1419: the file's locale decides («fa» Persian, «ar» Hijri; for «ar» the Hijri years 1300–1342
 * and 1501–1599 are read by the tabular calendar); without it — «ambiguous», not converted. Years under 1300 and from
 * 1501 to 2399 are read as Gregorian, as before.
 */
export function yearCalendar(year: number, locale?: string): YearCalendar | null {
  if (year >= BUDDHIST_YEARS.first && year <= BUDDHIST_YEARS.last) return "buddhist";
  const lang = language(locale);
  const arabic = lang === "ar";
  const hijri = inTable(year) || (arabic && year >= 1300 && year <= 1599);
  const jalali = year >= JALALI_RANGE.first && year <= JALALI_RANGE.last;
  if (hijri && jalali) return lang === "fa" ? "jalali" : arabic ? "hijri" : "ambiguous";
  return hijri ? "hijri" : jalali ? "jalali" : null;
}
