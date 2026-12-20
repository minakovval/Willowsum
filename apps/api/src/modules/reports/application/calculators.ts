import { Money } from "@willowsum/domain-kernel";
import { monthEnds } from "../domain/calculators.ts";
import type { SnapshotKey } from "../domain/summary-snapshots.ts";
import type { Recompute } from "./summary-snapshots.ts";

/** One account counted in net worth: a ledger account of one currency, of a cash or a credit account. */
export interface NetWorthAccount {
  readonly ledgerAccountId: string;
  readonly currency: string;
  readonly group: "cash" | "credit";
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
 * the accounts counted in net worth (accounts), their balances (ledger), the conversion (fx-rates) and «today» of the
 * space (household). Every call is bound to one space; nothing here writes.
 */
export interface SnapshotSources {
  today(householdId: string): Promise<string>;
  accounts(householdId: string): Promise<readonly NetWorthAccount[]>;
  /**
   * The ledger's natural balance of a ledger account at the end of each date, in the order given: a credit account's
   * (a liability's) debt is positive, so the calculators subtract it (as `shownBalance` of accounts, FIN-12 AC9).
   */
  balances(
    householdId: string,
    ledgerAccountId: string,
    dates: readonly string[],
  ): Promise<readonly string[]>;
  /** The amounts as one sum in the reporting currency; `date` the day whose rate converts the amount. */
  convert(
    householdId: string,
    amounts: readonly { readonly amount: string; readonly currency: string; readonly date: string }[],
    today: string,
  ): Promise<ReportedSum>;
}

/** The value of the «net-worth» snapshot: the sum of the balances of the accounts counted in net worth on `date`. */
export interface NetWorthValue extends ReportedSum {
  readonly date: string;
}

/** The value of the «history» snapshot: net worth at the end of each of the last months. */
export interface HistoryValue {
  readonly currency: string;
  readonly points: readonly NetWorthValue[];
}

/** The value of the «report» snapshot: net worth on `date` split into cash and credit accounts. */
export interface ReportValue {
  readonly date: string;
  readonly currency: string;
  readonly total: NetWorthValue;
  readonly groups: readonly { readonly group: "cash" | "credit"; readonly sum: ReportedSum }[];
}

/** The sum of a point, without its date. */
const sumOf = (p: NetWorthValue): ReportedSum => ({
  currency: p.currency,
  total: p.total,
  approximate: p.approximate,
  unavailableCount: p.unavailableCount,
});

/** A debt lowers net worth: the natural balance of a credit account (positive when owed) counts negated. */
const signed = (a: NetWorthAccount, balance: string): string =>
  a.group === "credit" ? Money.of(balance, a.currency).negated().toDecimalString() : balance;

async function seriesOf(
  sources: SnapshotSources,
  householdId: string,
  accounts: readonly NetWorthAccount[],
  dates: readonly string[],
  today: string,
): Promise<NetWorthValue[]> {
  const balances = await Promise.all(
    accounts.map((a) => sources.balances(householdId, a.ledgerAccountId, dates)),
  );
  return Promise.all(
    dates.map(async (date, i) => ({
      date,
      ...(await sources.convert(
        householdId,
        accounts.map((a, k) => ({ amount: signed(a, balances[k]![i]!), currency: a.currency, date })),
        today,
      )),
    })),
  );
}

export async function computeNetWorth(sources: SnapshotSources, householdId: string): Promise<NetWorthValue> {
  const today = await sources.today(householdId);
  const [point] = await seriesOf(sources, householdId, await sources.accounts(householdId), [today], today);
  return point!;
}

export async function computeHistory(sources: SnapshotSources, householdId: string): Promise<HistoryValue> {
  const today = await sources.today(householdId);
  const points = await seriesOf(
    sources,
    householdId,
    await sources.accounts(householdId),
    monthEnds(today),
    today,
  );
  return { currency: points[0]!.currency, points };
}

export async function computeReport(sources: SnapshotSources, householdId: string): Promise<ReportValue> {
  const today = await sources.today(householdId);
  const accounts = await sources.accounts(householdId);
  const [total] = await seriesOf(sources, householdId, accounts, [today], today);
  const groups = await Promise.all(
    (["cash", "credit"] as const).map(async (group) => {
      const [point] = await seriesOf(
        sources,
        householdId,
        accounts.filter((a) => a.group === group),
        [today],
        today,
      );
      return { group, sum: sumOf(point!) };
    }),
  );
  return { date: today, currency: total!.currency, total: total!, groups };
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
        return computeReport(sources, key.householdId);
    }
  };
}
