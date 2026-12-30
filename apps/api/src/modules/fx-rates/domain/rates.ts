import {
  BRAND_NAME,
  Decimal,
  RATE_MAX_SCALE,
  currencyAcceptedBefore,
  exchangeRate,
  type ExchangeRate,
} from "@willowsum/domain-kernel";

/**
 * Exchange rates of VAL-05@PoC. The one source is the National Bank of Ukraine (FR 3, owner decision
 * 2026-11-12): official rates of each currency to the hryvnia. Every other pair is a cross rate through the
 * hryvnia on the same date, and its source is the NBU too.
 */
export const PIVOT_CURRENCY = "UAH";
/** The source recorded with every rate (shown to users as «НБУ»). */
export const NBU_SOURCE = "NBU";

/** The euro: the base of the ECB reference rates (VAL-05@accounts FR 3). */
export const ECB_BASE = "EUR";
/** The source recorded with every ECB rate (shown to users as «ЄЦБ»). */
export const ECB_SOURCE = "ECB";

/**
 * One official rate on `date`, as its source publishes it: the NBU's (`base` the hryvnia, the default) is
 * «1 `currency` = `rate` UAH»; the ECB's (`base` the euro, VAL-05@accounts FR 3) is «1 EUR = `rate` `currency`».
 */
export interface PivotRate {
  readonly currency: string;
  readonly rate: Decimal;
  readonly date: string;
  readonly source: string;
  readonly base?: string;
}

export class RateUnavailableError extends Error {
  constructor() {
    super("No rate on or before the requested date");
    this.name = "RateUnavailableError";
  }
}

/**
 * The rate `from` → `to` from two official rates of the same date (FR 3): through the hryvnia (NBU) 1 from =
 * from.rate / to.rate units of `to`; through the euro (ECB, «1 EUR = rate currency») 1 from = to.rate / from.rate.
 * The pivot itself has no row: its rate to itself is 1. The quotient keeps 18 decimals (half to even),
 * the scale a rate may have (NFR-06).
 */
export function crossRate(
  from: string,
  to: string,
  date: string,
  source: string,
  pivotRates: ReadonlyMap<string, Decimal>,
  pivot: string = PIVOT_CURRENCY,
): ExchangeRate {
  const one = new Decimal("1");
  const of = (currency: string): Decimal => {
    if (currency === pivot) return one;
    const rate = pivotRates.get(currency);
    if (!rate) throw new RateUnavailableError();
    return rate;
  };
  // The NBU quotes «1 currency = x UAH», the ECB «1 EUR = x currency» (as published, never inverted when stored):
  // one division here, the only rounding before display.
  const quotient = pivot === ECB_BASE ? of(to).dividedBy(of(from)) : of(from).dividedBy(of(to));
  const rate = quotient.toDecimalPlaces(RATE_MAX_SCALE, Decimal.ROUND_HALF_EVEN);
  if (rate.isZero()) throw new RateUnavailableError();
  return exchangeRate({ base: from, quote: to, rate, date, source });
}

/**
 * Whether a currency has an official (market) rate on `date` (YYYY-MM-DD): every currency does, except a withdrawn
 * one kept for old balances from the day it was withdrawn — HRK from 2023-01-01 (owner decision 2026-12-04, «1а»).
 * From that day it converts to its successor only at the fixed rate (`fixedConversionRate`); no other pair, no
 * stored rate and no nearest earlier rate serves it.
 */
export function quotedCurrencyOn(currency: string, date: string): boolean {
  const until = currencyAcceptedBefore(currency);
  return until === null || date < until;
}

/** Whether a pair has an official rate on `date`: both currencies are quoted then (`quotedCurrencyOn`). */
export function quotedOn(from: string, to: string, date: string): boolean {
  return quotedCurrencyOn(from, date) && quotedCurrencyOn(to, date);
}

const HOUR_MS = 60 * 60 * 1000;
/** Rates are updated once a day (FR 2). */
export const REFRESH_INTERVAL_MS = 24 * HOUR_MS;
/** No successful update for this long → an error-level event in the server log (FR 4, AC2). */
export const STALE_AFTER_MS = 24 * HOUR_MS;
/** Failures retried at the short pause before the exponential pauses start (assumption of VAL-05@PoC). */
export const QUICK_RETRIES = 3;
/** Pause after each of the first three failures in a row (lead decision, not set by the requirement). */
export const QUICK_RETRY_MS = 15 * 60 * 1000;

/**
 * Pause before the next attempt after `failures` failed attempts in a row (FR 4; assumption of VAL-05@PoC):
 * after 3 failures in a row the pauses are 1 h, 2 h, 4 h and so on, doubling, but never above 24 h.
 */
export function retryDelayMs(failures: number): number {
  if (failures < 1) return REFRESH_INTERVAL_MS;
  if (failures < QUICK_RETRIES) return QUICK_RETRY_MS;
  return Math.min(HOUR_MS * 2 ** Math.min(failures - QUICK_RETRIES, 5), REFRESH_INTERVAL_MS);
}

const KYIV_DATE = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Kyiv",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** The calendar date in Kyiv (YYYY-MM-DD): the date the NBU sets its official rates for. */
export function kyivDate(ms: number): string {
  return KYIV_DATE.format(new Date(ms));
}

/**
 * The stale period an alert belongs to: everything after one successful update (or, before the first one, the
 * whole time without any). At most one alert letter goes out per period (FR 4, AC2).
 */
export function stalePeriodKey(lastSuccessAt: number | null): string {
  return lastSuccessAt === null ? "never" : new Date(lastSuccessAt).toISOString();
}

/** `2026-11-12 14:00 UTC`: minutes only, so the letter carries no decimal-looking number. */
function utcMinute(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/**
 * The alert letter to the product owner (FR 4, AC2; owner decision 2026-11-12: PoC alerts are letters from the
 * app). Facts only: since when there is no update and how many attempts failed. No amounts, rates, currencies,
 * account names or personal data.
 */
export function staleAlertMessage(info: { lastSuccessAt: number | null; failures: number }): {
  subject: string;
  text: string;
} {
  const since =
    info.lastSuccessAt === null
      ? "Успішного оновлення ще не було."
      : `Останнє успішне оновлення: ${utcMinute(info.lastSuccessAt)}.`;
  return {
    subject: `${BRAND_NAME}: курси валют не оновлювалися понад 24 год`,
    text: [
      "Щоденне оновлення курсів валют не вдається понад 24 години.",
      since,
      `Невдалих спроб поспіль: ${info.failures}.`,
      "Застосунок показує суми за останніми успішними курсами і продовжує повторні спроби.",
      "Подробиці — подія fx_rates.stale у журналі сервера.",
      "Наступний такий лист прийде лише після нового успішного оновлення і нових 24 годин без нього.",
    ].join("\n"),
  };
}

/** How many calendar days older than the NBU's a day of ECB rates may be and still serve a pair without the hryvnia. */
export const ECB_MAX_LAG_DAYS = 3;

/**
 * Whether the ECB's day of rates is current beside the NBU's (VAL-05@accounts FR 3): the ECB publishes after the NBU
 * day has begun and on working days only, so its date trails the NBU's by a day or a weekend; more than
 * `ECB_MAX_LAG_DAYS` calendar days behind means a silent source, and the NBU's cross rate serves the pair.
 */
export function ecbIsCurrent(ecbDate: string, nbuDate: string): boolean {
  const days = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;
  return days(nbuDate) - days(ecbDate) <= ECB_MAX_LAG_DAYS;
}

/** How far back past rates are loaded (VAL-05@accounts; owner decision 2026-12-28). */
export const HISTORY_YEARS = 12;
/** The most the NBU's range endpoint gives with all currencies in one request. */
export const NBU_RANGE_YEARS = 3;
/** The history counts as loaded when it begins at most this many days after its edge (holidays, a passing day). */
export const HISTORY_SLACK_DAYS = 7;

export const addDays = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The first day of `years` years ending on `to`: `to` minus the years plus 1 day, so never longer. */
export function historyStart(to: string, years: number = HISTORY_YEARS): string {
  const d = new Date(`${to}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() - years);
  return addDays(d.toISOString().slice(0, 10), 1);
}

/** What the store already holds of the past. */
export interface StoredHistory {
  /** The earliest day with an NBU rate, or null. */
  readonly nbuFirst: string | null;
  /** The earliest day with an ECB rate, or null. */
  readonly ecbFirst: string | null;
  /** The earliest day without NBU rates after a stored one, from the history's edge up to yesterday, or null. */
  readonly nbuMissingFrom: string | null;
}

/**
 * From which day an update asks the sources, or null for today only: 12 years back while the ECB's history does
 * not reach that far (its one file has them all), 3 years while the NBU's newest part is missing, else the first
 * day missed (the server was off; the NBU sets a rate for every calendar day). The NBU gives at most 3 years of
 * the range; its older years are loaded after the update (`NBU_RANGE_YEARS`).
 */
export function historyFrom(today: string, stored: StoredHistory): string | null {
  const reaches = (first: string | null, edge: string) =>
    first !== null && first <= addDays(edge, HISTORY_SLACK_DAYS);
  const whole = historyStart(today);
  const recent = historyStart(today, NBU_RANGE_YEARS);
  if (!reaches(stored.ecbFirst, whole)) return whole;
  return reaches(stored.nbuFirst, recent) ? stored.nbuMissingFrom : recent;
}
