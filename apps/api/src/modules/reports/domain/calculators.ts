// ARC-10@accounts FR2: the dates the snapshot calculators read. Pure; «today» is read once by the caller (ARC-03 FR 7).

/** The months of the history snapshot, the current one included. */
export const HISTORY_MONTHS = 12;

const lastDayOf = (year: number, month: number): number => new Date(Date.UTC(year, month, 0)).getUTCDate();
const pad = (n: number): string => String(n).padStart(2, "0");

/**
 * The end of each of the last `count` months, oldest first; the current month ends on `today`, not on its last day
 * (a balance of a day that has not come is not known). `today` is YYYY-MM-DD.
 */
export function monthEnds(today: string, count: number = HISTORY_MONTHS): string[] {
  const [y, m] = today.split("-").map(Number) as [number, number];
  const dates: string[] = [];
  for (let back = count - 1; back >= 1; back -= 1) {
    const index = y * 12 + (m - 1) - back;
    const year = Math.floor(index / 12);
    const month = (index % 12) + 1;
    dates.push(`${year}-${pad(month)}-${pad(lastDayOf(year, month))}`);
  }
  dates.push(today);
  return dates;
}
