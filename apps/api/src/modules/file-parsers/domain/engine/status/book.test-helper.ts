import { Decimal } from "@willowsum/domain-kernel";

import type { LedgerRecord } from "../ledger.ts";
import { decideStatus, type PrintedFigure, type StatusGroup, type StatusOperation } from "./decide.ts";

export const d = (value: string | number) => new Decimal(value);

/** A row: amount (null when unknown), printed balance, date. */
export type RowSpec = readonly [amount: string | null, balance?: string | null, date?: string | null];

type FigureName = "opening" | "closing" | "turnoverIn" | "turnoverOut" | "countIn" | "countOut" | "countAll";

export interface GroupSpec extends Partial<Omit<StatusGroup, "figures" | "operations">> {
  readonly rows: readonly RowSpec[];
  /** Printed in lines of their own. */
  readonly figures?: Partial<Record<FigureName, string>>;
}

export const day = (n: number) => new Date(Date.UTC(2026, 2, 1 + n)).toISOString().slice(0, 10);

/** Lays the groups out in one ledger: each operation and each printed figure is a record. */
export function book(specs: readonly GroupSpec[]) {
  const records: LedgerRecord[] = [];
  const add = (cls: LedgerRecord["class"], amount: Decimal | null, balance: Decimal | null) =>
    records.push({
      index: records.length,
      class: cls,
      reason: cls === "operation" ? "date-and-amount" : "known-total",
      marks: [],
      date: null,
      continuationOf: null,
      amount,
      balance,
    }) - 1;
  const groups = specs.map(({ rows, figures = {}, ...over }): StatusGroup => {
    const operations = rows.map(([amount, balance, date], i): StatusOperation => {
      const read = { amount: amount === null ? null : d(amount), balance: balance ? d(balance) : null };
      return {
        record: add("operation", read.amount, read.balance),
        date: date === undefined ? day(i) : date,
        ...read,
      };
    });
    const lines = Object.fromEntries(
      Object.entries(figures).map(([name, value]): [string, PrintedFigure] => [
        name,
        { record: add("total", d(value), null), value: d(value) },
      ]),
    );
    return {
      account: null,
      currency: "EUR",
      balancePlace: "after",
      balanceMeans: "money",
      previous: null,
      ...over,
      operations,
      figures: lines,
    };
  });
  return { ledger: { records }, groups };
}

export const statusOf = (spec: GroupSpec) => decideStatus(book([spec])).groups[0]!;
