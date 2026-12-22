import type { SnapshotKey } from "../domain/summary-snapshots.ts";
import { monthEnds } from "../domain/calculators.ts";
import type { Recompute } from "./summary-snapshots.ts";

/** An amount of one currency, a decimal string. */
export interface Holding {
  readonly amount: string;
  readonly currency: string;
}

/** What counts in net worth on one date (module accounts): per currency; a debt is positive in `liabilities`. */
export interface DayHoldings {
  readonly date: string;
  readonly assets: readonly Holding[];
  readonly liabilities: readonly Holding[];
  /** Assets less debts, netted per currency. */
  readonly net: readonly Holding[];
}

/** What the reporting-currency conversion says about a sum (fx-rates VAL-04); amounts are decimal strings. */
export interface ReportedSum {
  readonly currency: string;
  /** Null when amounts exist and none has a rate. */
  readonly total: string | null;
  readonly approximate: boolean;
  readonly unavailableCount: number;
}

/**
 * The data the calculators read, through the public interfaces of the modules that own it (wired in src/wiring.ts):
 * what counts in net worth (accounts, over the ledger), the conversion (fx-rates), «today» of the space and the moment
 * it passes a date (household). Every call is bound to one space; nothing here writes.
 */
export interface SnapshotSources {
  today(householdId: string): Promise<string>;
  dayEnd(householdId: string, date: string): Promise<Date>;
  holdings(householdId: string, dates: readonly string[], today: string): Promise<readonly DayHoldings[]>;
  /**
   * The amounts as one sum in the reporting currency; `date` the day whose rate converts them, null for «today»'s
   * latest rate, as the accounts summary converts.
   */
  convert(
    householdId: string,
    amounts: readonly (Holding & { readonly date: string | null })[],
    today: string,
  ): Promise<ReportedSum>;
}

/** The value of the «net-worth» snapshot, and one point of the history: net worth, assets and debts on `date`. */
export interface NetWorthValue extends ReportedSum {
  readonly date: string;
  readonly assets: ReportedSum;
  readonly liabilities: ReportedSum;
  /** Some amount is in another currency than the reporting one: new exchange rates move the value. */
  readonly usesRates: boolean;
}

/** The value of the «history» snapshot: net worth at the end of each of the last months. */
export interface HistoryValue {
  readonly currency: string;
  readonly points: readonly NetWorthValue[];
  readonly usesRates: boolean;
}

async function seriesOf(
  sources: SnapshotSources,
  householdId: string,
  dates: readonly string[],
  today: string,
): Promise<NetWorthValue[]> {
  const holdings = await sources.holdings(householdId, dates, today);
  return Promise.all(
    holdings.map(async (day) => {
      const sum = (amounts: readonly Holding[]) =>
        sources.convert(
          householdId,
          amounts.map((a) => ({ ...a, date: day.date === today ? null : day.date })),
          today,
        );
      const [net, assets, liabilities] = await Promise.all([
        sum(day.net),
        sum(day.assets),
        sum(day.liabilities),
      ]);
      const usesRates = [...day.assets, ...day.liabilities].some((a) => a.currency !== net.currency);
      return { date: day.date, ...net, assets, liabilities, usesRates };
    }),
  );
}

export async function computeNetWorth(sources: SnapshotSources, householdId: string): Promise<NetWorthValue> {
  const today = await sources.today(householdId);
  const [point] = await seriesOf(sources, householdId, [today], today);
  return point!;
}

export async function computeHistory(sources: SnapshotSources, householdId: string): Promise<HistoryValue> {
  const today = await sources.today(householdId);
  const points = await seriesOf(sources, householdId, monthEnds(today), today);
  return { currency: points[0]!.currency, points, usesRates: points.some((p) => p.usesRates) };
}

/** The date a stored value was computed for (net worth: its date; history: its last point); undefined without one. */
export function valueDate(value: unknown): string | undefined {
  const v = value as { date?: string; points?: readonly { date?: string }[] } | null | undefined;
  return v?.date ?? v?.points?.at(-1)?.date;
}

/** The calculators as the job's recompute: one per snapshot kind (a missing kind is a bug, not a silent skip). */
export function snapshotCalculators(sources: SnapshotSources): Recompute {
  return async (key: SnapshotKey) => {
    switch (key.kind) {
      case "net-worth":
        return computeNetWorth(sources, key.householdId);
      case "history":
        return computeHistory(sources, key.householdId);
      case "report":
        // The «report» snapshot is defined together with RPT-01 (release capital-1); nothing marks it stale before.
        throw new Error("snapshot kind «report» is not computed before RPT-01 (capital-1)");
    }
  };
}
