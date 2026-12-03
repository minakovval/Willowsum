// GRID-02@PoC FR 16: the dates of the account card's balance chart («1М · 3М · 1Р · Усе»). Pure calendar dates.

/** The chart's period switch: «1М», «3М» (the default), «1Р», «Усе». */
export const BALANCE_RANGES = ["1m", "3m", "1y", "all"] as const;
export type BalanceRange = (typeof BALANCE_RANGES)[number];
export const DEFAULT_BALANCE_RANGE: BalanceRange = "3m";

/** The most points one currency's line has, whatever the range and the account's age. */
export const BALANCE_HISTORY_POINTS_MAX = 100;

export interface BalanceHistoryStep {
  readonly unit: "day" | "week" | "month";
  readonly size: number;
}

const DAY_MS = 86_400_000;
const MONTHS_BACK: Record<Exclude<BalanceRange, "all">, number> = { "1m": 1, "3m": 3, "1y": 12 };

const parts = (date: string) => date.split("-").map(Number) as [number, number, number];
const format = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const minusDays = (date: string, days: number) => {
  const [y, m, d] = parts(date);
  return format(Date.UTC(y, m - 1, d) - days * DAY_MS);
};
/** The same day `months` months earlier, clamped to that month's last day (31 March → 28 or 29 February). */
const minusMonths = (date: string, months: number) => {
  const [y, m, d] = parts(date);
  const index = y * 12 + (m - 1) - months;
  const year = Math.floor(index / 12);
  const month = index - year * 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return format(Date.UTC(year, month, Math.min(d, last)));
};

function stepBack(start: string, at: (k: number) => string): string[] {
  const dates: string[] = [];
  for (let k = 0; ; k++) {
    const date = at(k);
    if (date < start) break;
    dates.push(date);
  }
  if (dates.at(-1) !== start) dates.push(start);
  return dates.reverse();
}

/**
 * The chart's dates for a range, oldest first: stepping back from today (always the last point, so it is the card's
 * balance) to the range's start — a month, three months, a year back, or the account's opening for «Усе» — and the
 * start itself; never before the opening. Daily for «1М» and «3М», weekly for «1Р», monthly for «Усе», whose step
 * widens to whole months so the line never has more than `BALANCE_HISTORY_POINTS_MAX` points.
 */
export function balanceHistoryDates(
  range: BalanceRange,
  today: string,
  openedOn: string,
): { readonly step: BalanceHistoryStep; readonly dates: readonly string[] } {
  const rangeStart = range === "all" ? openedOn : minusMonths(today, MONTHS_BACK[range]);
  let start = rangeStart < openedOn ? openedOn : rangeStart;
  if (start > today) start = today;
  if (range === "1m" || range === "3m")
    return { step: { unit: "day", size: 1 }, dates: stepBack(start, (k) => minusDays(today, k)) };
  if (range === "1y")
    return { step: { unit: "week", size: 1 }, dates: stepBack(start, (k) => minusDays(today, 7 * k)) };
  const [ty, tm] = parts(today);
  const [sy, sm] = parts(start);
  const months = (ty - sy) * 12 + (tm - sm);
  // Points: today, every `size` months back while not before the start, and the start: at most months / size + 2.
  let size = Math.max(1, Math.ceil(months / (BALANCE_HISTORY_POINTS_MAX - 2)));
  for (;;) {
    const dates = stepBack(start, (k) => minusMonths(today, k * size));
    if (dates.length <= BALANCE_HISTORY_POINTS_MAX) return { step: { unit: "month", size }, dates };
    size += 1;
  }
}
