import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import type { CashflowCategory } from "../domain/index.ts";
import {
  carriedLoanInterestAt,
  cashflowReport,
  loanSpending,
  type CashflowConverted,
  type CashflowFlowReads,
  type CashflowLoanOperation,
  type CashflowReads,
} from "./index.ts";

const eur = (a: string) => Money.of(a, "EUR");
const H = "space-1";
const categories: CashflowCategory[] = [
  { id: "interest", kind: "expense", state: "active", mergedInto: null, systemKey: "loan-interest" },
];
const op = (
  id: string,
  amount: string,
  date: string,
  extra: Partial<CashflowLoanOperation> = {},
): CashflowLoanOperation => ({
  id,
  accountId: "loan",
  amount: eur(amount),
  date,
  source: "imported",
  transfer: false,
  fromAccountId: null,
  ...extra,
});

function world(
  ops: CashflowLoanOperation[],
  opts: { budget?: string[]; own?: Map<string, string>; pending?: Set<string>; currency?: string } = {},
) {
  const budget = opts.budget ?? ["current"];
  const reads: CashflowReads & CashflowFlowReads = {
    categories: async () => categories,
    accountIds: async () => budget,
    transactions: async (_h, ids) =>
      ops
        .filter((o) => ids.includes(o.accountId))
        .map((o) => ({ id: o.id, amount: o.amount, date: o.date, parts: null })),
    categoriesOf: async () => opts.own ?? new Map(),
    pendingTransferSides: async () => opts.pending ?? new Set(),
    convert: async (amounts): Promise<CashflowConverted> => ({
      values: amounts.map((a) => a.amount),
      nearestRateCount: 0,
      unavailableCount: 0,
    }),
    investmentAccountIds: async () => new Set(),
    transfers: async () => [],
    goalAccounts: async () => [],
    goalMarks: async () => [],
    goalSpends: async () => new Map(),
    loans: async () => [
      {
        accountId: "loan",
        currency: opts.currency ?? "EUR",
        ledgerAccountId: "w",
        openedOn: "2026-01-01",
        adjustedOn: null,
        rates: [{ validFrom: null, annualRate: "6" }],
      },
    ],
    loanOperations: async (_h, ids, from, to) =>
      ops.filter((o) => ids.includes(o.accountId) && o.date >= from && o.date <= to),
    debtsAt: async (_h, _l, dates) => dates.map(() => eur("12000.00")),
  };
  return reads;
}
const carried = async (r: ReturnType<typeof world>) =>
  (await carriedLoanInterestAt(r, H, ["2026-09-30"]))[0]!.get("w")?.toString() ?? "none";
const report = async (r: ReturnType<typeof world>) =>
  (await cashflowReport({ reads: r, currency: "EUR", today: async () => "2026-11-20" }, H, ["2026-09"]))
    .months[0]!;

describe("FIN-01@PoC FR 26 (#1215, security review): the bank-interest classification guards", () => {
  it("FIN-01@PoC FR 26: the bank row is the month's only interest — the report's expenses are the bank row, nothing calculated on top", async () => {
    const r = world([op("i", "-60.00", "2026-09-01"), op("p", "650.00", "2026-09-05", { source: "manual" })]);
    expect((await report(r)).expenses).toEqual(eur("60.00"));
    expect(await carried(r)).toBe("none");
  });
  it("FIN-01@PoC FR 26: an imported inflow (a payment) is not the bank's interest — the month is calculated", async () => {
    const r = world([op("p", "650.00", "2026-09-05")]);
    expect(await carried(r)).not.toBe("none");
  });
  it("FIN-01@PoC FR 26: the outflow side of a transfer from the loan account is not the bank's interest", async () => {
    const r = world([
      op("t", "-60.00", "2026-09-01", { transfer: true }),
      op("p", "650.00", "2026-09-05", { source: "manual" }),
    ]);
    expect(await carried(r)).not.toBe("none");
    expect((await loanSpending(r, H, "2026-09-01", "2026-09-30")).every((s) => s.calculated)).toBe(true);
  });
  it("FIN-01@PoC FR 26: a side with a source account (fromAccountId) is not the bank's interest even without the transfer flag", async () => {
    const r = world([
      {
        id: "t",
        accountId: "loan",
        amount: eur("-60.00"),
        date: "2026-09-01",
        source: "imported",
        fromAccountId: "current",
      },
      op("p", "650.00", "2026-09-05", { source: "manual" }),
    ]);
    expect(await carried(r)).not.toBe("none");
  });
  it("FIN-01@PoC FR 26: a side of a proposed pair is neither the bank's interest nor spending", async () => {
    const r = world(
      [op("x", "-60.00", "2026-09-01"), op("p", "650.00", "2026-09-05", { source: "manual" })],
      { pending: new Set(["x"]) },
    );
    expect(await carried(r)).not.toBe("none");
    expect((await loanSpending(r, H, "2026-09-01", "2026-09-30")).map((s) => s.calculated)).toEqual([true]);
  });
  it("FIN-01@PoC FR 26: a debit in another currency than the loan's does not cancel the month's calculation", async () => {
    const r = world([
      op("x", "-60.00", "2026-09-01", { amount: Money.of("-60.00", "USD") }),
      op("p", "650.00", "2026-09-05", { source: "manual" }),
    ]);
    expect(await carried(r)).not.toBe("none");
  });
  it("FIN-01@PoC FR 26: an imported debit on another account does not cancel the loan's month", async () => {
    const r = world([
      op("x", "-60.00", "2026-09-01", { accountId: "current" }),
      op("p", "650.00", "2026-09-05", { source: "manual" }),
    ]);
    expect(await carried(r)).not.toBe("none");
  });
  it("FIN-01@PoC FR 26 (#1215 follow-up): a loan account switched into the budget — its uncategorised bank row is counted once, not twice", async () => {
    const r = world([op("i", "-60.00", "2026-09-01")], { budget: ["current", "loan"] });
    expect((await report(r)).expenses).toEqual(eur("60.00"));
  });
  it("FIN-01@PoC FR 26 (#1215 follow-up, pre-existing): a loan account in the budget — its bank row in «Відсотки за кредитами» is counted once, not twice", async () => {
    const r = world([op("i", "-60.00", "2026-09-01")], {
      budget: ["current", "loan"],
      own: new Map([["i", "interest"]]),
    });
    expect((await report(r)).expenses).toEqual(eur("60.00"));
  });
});
