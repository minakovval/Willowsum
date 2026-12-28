import { HISTORY_SLACK_DAYS, addDays } from "./rates.ts";

/** How far a currency's newest day may trail its official source's newest day while the source still publishes it. */
export const OFFICIAL_DROPPED_DAYS = 3;

/**
 * Whether an official source still publishes what was asked (VAL-05@accounts FR 8): `date` is its newest day for it,
 * `latest` its newest day for any currency, both on or before the asked date. A source that lags as a whole (a failed
 * load, a holiday) lags in both, so it changes nothing.
 */
export function stillPublishes(date: string, latest: string): boolean {
  return date >= addDays(latest, -OFFICIAL_DROPPED_DAYS);
}

/**
 * The third source (VAL-05@accounts FR 6): the Frankfurter service, a blended average of central banks' rates for
 * about 160 currencies, against the euro. Not an official rate: users see «середній курс центробанків».
 */
export const BLENDED_SOURCE = "FRANKFURTER";

/** The first day of its history. */
export const BLENDED_HISTORY_START = "1999-01-01";

/** The source's first day with rates: the first working day of 1999. */
const FIRST_RATES_DAY = "1999-01-04";

/**
 * Whether an answer covers a part of a past year (VAL-05@accounts FR 7): a rate near its first and near its last day.
 * A part that is not covered is not stored, so it is asked again.
 */
export function coversYearPart(rates: readonly { date: string }[], from: string, to: string): boolean {
  const first = from < FIRST_RATES_DAY ? FIRST_RATES_DAY : from;
  return (
    rates.some((r) => r.date <= addDays(first, HISTORY_SLACK_DAYS)) &&
    rates.some((r) => r.date >= addDays(to, -HISTORY_SLACK_DAYS))
  );
}

/** The source may still move the rates of the last days; older stored rates never change (VAL-05@accounts FR 7). */
export const BLENDED_SETTLING_DAYS = 3;

/** The oldest date whose stored rate a new answer may still replace. */
export function blendedSettlingFrom(today: string): string {
  return addDays(today, -BLENDED_SETTLING_DAYS);
}

/** `from`…`to` cut into calendar years, oldest first: one request each (a year is a few megabytes). */
export function calendarYears(from: string, to: string): { from: string; to: string }[] {
  const parts: { from: string; to: string }[] = [];
  for (let start = from; start <= to;) {
    const year = start.slice(0, 4);
    const end = `${year}-12-31` < to ? `${year}-12-31` : to;
    parts.push({ from: start, to: end });
    start = addDays(end, 1);
  }
  return parts;
}
