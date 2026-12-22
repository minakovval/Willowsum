/**
 * Currencies of a space and the rate of a date (VAL-04@PoC). Pure rules: no I/O.
 */

/**
 * The reporting currency of a space (FR 2): in this release always EUR, for any locale, with no choice. The
 * attribute itself belongs to the space (household, ACC-06 / ACC-08); this is the value every space has in PoC.
 */
export const REPORTING_CURRENCY = "EUR";

/**
 * Currencies with restricted convertibility (edge case 2): the official rate is used, with the warning «Офіційний
 * курс, ринковий може відрізнятися». Currencies under exchange controls whose official rate commonly differs from
 * the market one. Reference data, not a rule: changing the list is a data change (open owner question in the PR).
 */
export const RESTRICTED_CONVERTIBILITY: ReadonlySet<string> = new Set([
  "ARS",
  "BYN",
  "CUP",
  "ETB",
  "IRR",
  "KPW",
  "LBP",
  "MMK",
  "NGN",
  "RUB",
  "SYP",
  "UZS",
  "VES",
]);

export function isRestrictedConvertibility(currency: string): boolean {
  return RESTRICTED_CONVERTIBILITY.has(currency);
}

const DAY_MS = 24 * 60 * 60 * 1000;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Days since 1970-01-01 of a calendar date (YYYY-MM-DD); a day count, never an amount. */
function dayNumber(date: string): number {
  const m = ISO_DATE_RE.exec(date);
  if (!m) throw new Error("fx-rates: a date is YYYY-MM-DD");
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS;
}

/** Saturday or Sunday (1970-01-01 was a Thursday). */
function isWeekendDay(day: number): boolean {
  const weekday = (((day + 4) % 7) + 7) % 7; // 0 = Sunday
  return weekday === 0 || weekday === 6;
}

/**
 * Whether a rate of `rateDate` is the rate of `requestedDate` (business rules, AC4, edge case 1): the same date,
 * or a working day followed only by weekend days up to the requested date (a Saturday or Sunday takes the
 * previous working day's rate). Anything else — a working day without its rate, a holiday (no holiday calendar in
 * PoC), an older rate — is the nearest available rate and the amount is «приблизно» (edge case 3).
 */
export function rateCoversDate(rateDate: string, requestedDate: string): boolean {
  const from = dayNumber(rateDate);
  const to = dayNumber(requestedDate);
  if (from > to) return false;
  for (let day = from + 1; day <= to; day += 1) if (!isWeekendDay(day)) return false;
  return true;
}

/** A rate not updated for more than this many working days is stale (INV-02@accounts FR 5). */
export const STALE_RATE_WORKING_DAYS = 3;

/**
 * Whether a rate of `rateDate` is stale on `date` (the report date or «today» of a balance, a transaction's own
 * date): more than {@link STALE_RATE_WORKING_DAYS} working days lie after the rate's date up to `date`, both
 * YYYY-MM-DD. Saturdays and Sundays do not count; there is no holiday calendar, so a holiday counts as a working
 * day (a holiday of up to 3 days still gives no mark). The mark is «Застарілий курс від <rateDate>».
 */
export function rateIsStale(rateDate: string, date: string): boolean {
  const to = dayNumber(date);
  let working = 0;
  for (let day = dayNumber(rateDate) + 1; day <= to; day += 1) {
    if (!isWeekendDay(day)) working += 1;
    if (working > STALE_RATE_WORKING_DAYS) return true;
  }
  return false;
}

/**
 * «Today» (balances, values and list totals at the rate of the day of display; business rules, AC5, edge case 2):
 * the amount is «приблизно» when the latest available rate of its currency is older than this many calendar days
 * from today's Kyiv date (owner decision 2026-11-13). Calendar days, weekends included: on Monday, Friday's rate
 * (3 days) is plain.
 */
export const TODAY_RATE_MAX_AGE_DAYS = 3;

/**
 * Whether «today»'s amount at a rate of `rateDate` is «приблизно»: `today` (the Kyiv date, YYYY-MM-DD) minus
 * `rateDate` is more than {@link TODAY_RATE_MAX_AGE_DAYS} calendar days. Exactly 3 days is not; a rate dated after
 * today is never «older» (and `convert` refuses it anyway).
 */
export function todayRateIsApproximate(rateDate: string, today: string): boolean {
  return dayNumber(today) - dayNumber(rateDate) > TODAY_RATE_MAX_AGE_DAYS;
}
