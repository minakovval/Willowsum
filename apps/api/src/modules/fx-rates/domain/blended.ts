import { addDays } from "./rates.ts";

/**
 * The third source (VAL-05@accounts FR 6): the Frankfurter service, a blended average of central banks' rates for
 * about 160 currencies, against the euro. Not an official rate: users see «середній курс центробанків».
 */
export const BLENDED_SOURCE = "FRANKFURTER";

/** The first day of its history. */
export const BLENDED_HISTORY_START = "1999-01-01";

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
