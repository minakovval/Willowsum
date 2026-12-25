// Gregorian days as integers: no `Date`, no locale, no clock.
export const isLeap = (year: number): boolean => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);

const LENGTHS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** The longest the month ever is (February has 29) without a year, its real length with one. */
export function monthLength(month: number, year: number | null): number {
  if (month === 2 && year !== null && !isLeap(year)) return 28;
  return LENGTHS[month - 1] ?? 0;
}

export const exists = (year: number | null, month: number, day: number): boolean =>
  day >= 1 && day <= monthLength(month, year);

const two = (n: number): string => String(n).padStart(2, "0");

export const isoDate = (year: number, month: number, day: number): string =>
  `${String(year).padStart(4, "0")}-${two(month)}-${two(day)}`;

export const monthDay = (month: number, day: number): string => `--${two(month)}-${two(day)}`;

/** Days since 1970-01-01 of an ISO date. */
export function epochDay(iso: string): number {
  const month = Number(iso.slice(5, 7));
  const year = Number(iso.slice(0, 4)) - (month <= 2 ? 1 : 0);
  const era = Math.floor(year / 400);
  const inEra = year - era * 400;
  const inYear = Math.floor((153 * ((month + 9) % 12) + 2) / 5) + Number(iso.slice(8, 10)) - 1;
  return era * 146_097 + inEra * 365 + Math.floor(inEra / 4) - Math.floor(inEra / 100) + inYear - 719_468;
}
