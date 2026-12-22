import {
  addMonths,
  historyBases,
  historyPeriods,
  HISTORY_MONTHS,
  LOOKBACK_MONTHS,
  monthHistory,
  periodDays,
  periodOf,
  proposeFromSpending,
  startChoices,
  type BaseRange,
  type BudgetCategory,
  type Period,
  type Proposal,
  type StartChoice,
  type Unavailable,
} from "../domain/index.ts";
import type { BudgetReads } from "./budget.ts";

/** What the budget wizard shows before the budget is saved (FR 2, FR 3, FR 5, FR 14). */
export interface Wizard {
  readonly today: string;
  /** FR 14, AC15: «Ви починаєте посеред періоду» — false on the 1st of a month (FR 5). No default choice. */
  readonly midPeriod: boolean;
  readonly starts: readonly StartChoice[];
  /** FR 2, FR 3, AC1, edge cases 1–2: «Створити за моїми витратами» — available or not, and its proposal. */
  readonly fromSpending: Proposal & {
    /** FR 2: the 3 months the proposal is over; null — not available. */
    readonly base: BaseRange | null;
    /** The base does not end with the last full month. */
    readonly outdated: boolean;
    /** The newest month with operations, the current one included; null — none. */
    readonly dataTo: Period | null;
    readonly periods: readonly BaseRange[];
    readonly unavailable: Unavailable | null;
  };
}

/**
 * The wizard's figures: the start choices for today and the proposal, read like a period (FR 12) from `accountIds` —
 * the accounts the budget would take — in the space's reporting currency. FR 2: the history is one read of the months
 * up to the last full one, back past the look-back from the last operation. `to` — the chosen base's last month
 * (without it the newest one); null — no such base. Read only: nothing is saved until «Створити бюджет»
 * (POST /v1/budget with the edited limits and income plan).
 */
export async function wizard(
  deps: {
    readonly today: (householdId: string) => Promise<string>;
    readonly reportingCurrency: string;
    readonly reads: BudgetReads;
  },
  householdId: string,
  accountIds: readonly string[],
  categories: ReadonlyMap<string, BudgetCategory>,
  to?: Period,
): Promise<Wizard | null> {
  const today = await deps.today(householdId);
  const currency = deps.reportingCurrency;
  const last = addMonths(periodOf(today), -1);
  const anchored = await deps.reads.historyEnd(householdId, accountIds, periodDays(last).to);
  const newest = await deps.reads.historyEnd(householdId, accountIds, today);
  const hasTransactions = newest !== null;
  const read = async (end: Period) => {
    const first = addMonths(end, 1 - LOOKBACK_MONTHS - HISTORY_MONTHS);
    const { amounts } = await deps.reads.window(
      householdId,
      accountIds,
      periodDays(first).from,
      periodDays(last).to,
      currency,
    );
    return { first, amounts };
  };
  const end = anchored === null ? last : periodOf(anchored);
  let { first, amounts } = await read(end);
  // The last operation may be in no sum (no rate): look back from the month of the last counted one, so that a base
  // always has its own 6 months (edge case 1).
  const counted = amounts.reduce<Period | null>(
    (m, a) => (a.noOperation !== true && (m === null || a.period > m) ? a.period : m),
    null,
  );
  if (counted !== null && counted < end) ({ first, amounts } = await read(counted));
  const byMonth = new Map<Period, (typeof amounts)[number][]>();
  for (const a of amounts) {
    const month = byMonth.get(a.period);
    if (month) month.push(a);
    else byMonth.set(a.period, [a]);
  }
  const months = historyPeriods(today, first).map((period) => {
    const own = byMonth.get(period) ?? [];
    // BUD-06@PoC FR 8: «Одноразова витрата» leaves the template «Створити за моїми витратами» (its averages), but its
    // month still has categorized history (FR 2: 3 months in a row) — #685.
    const history = monthHistory(
      period,
      currency,
      categories,
      own.filter((a) => a.oneOff !== true),
    );
    // FR 2: a month has operations when one is dated in it (`noOperation`: a share of another month's, a calculated sum).
    const dated = own.filter((a) => a.noOperation !== true);
    return {
      ...history,
      categorized: dated.some((a) => a.categoryId !== null),
      operations: dated.length,
      uncategorized: dated.filter((a) => a.categoryId === null).length,
    };
  });
  const bases = historyBases(months, hasTransactions);
  const base =
    to === undefined ? (bases.periods[0] ?? null) : (bases.periods.find((p) => p.to === to) ?? null);
  if (to !== undefined && base === null) return null;
  const at = base === null ? 0 : months.findIndex((m) => m.period === base.to);
  const { midPeriod, choices } = startChoices(today);
  return {
    today,
    midPeriod,
    starts: choices,
    fromSpending: {
      ...proposeFromSpending(currency, months.slice(at, at + HISTORY_MONTHS)),
      base,
      outdated: base !== null && base.to !== last,
      dataTo: newest !== null && periodOf(newest) > last ? periodOf(newest) : bases.dataTo,
      periods: bases.periods,
      unavailable: bases.unavailable,
    },
  };
}
