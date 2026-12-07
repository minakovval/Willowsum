import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { cashflowFlowReads, cashflowReads, type CashflowPorts } from "../adapters/http/services.ts";
import type { CashflowCategory } from "../domain/index.ts";
import {
  cashflowReport,
  type CashflowConverted,
  type CashflowDeps,
  type CashflowFlowReads,
  type CashflowLoanOperation,
  type CashflowReads,
  type CashflowTransaction,
} from "./index.ts";

/**
 * Issue #656 (follow-ups of BUD-08@PoC b) over fake reads: a flow with no rate, the 15-digit cap on a loan payment's
 * interest and principal, a payment from outside the budget, `empty`, a closed loan. Synthetic data.
 */
const eur = (a: string) => Money.of(a, "EUR");
const usd = (a: string) => Money.of(a, "USD");
const H = "space-1";
const categories: CashflowCategory[] = [
  { id: "salary", kind: "income", state: "active", mergedInto: null, systemKey: "salary" },
  { id: "interest", kind: "expense", state: "active", mergedInto: null, systemKey: "loan-interest" },
];

interface World {
  transactions?: CashflowTransaction[];
  marks?: { goalId: string; amount: Money; date: string }[];
  loanOps?: CashflowLoanOperation[];
  /** Amounts that convert to null (no rate, or over the cap). */
  dropped?: (m: Money) => boolean;
  loanOptions?: ({ closed?: boolean } | undefined)[];
}

function deps(w: World): CashflowDeps {
  const reads: CashflowReads & CashflowFlowReads = {
    categories: async () => categories,
    accountIds: async () => ["current"],
    transactions: async () => w.transactions ?? [],
    categoriesOf: async () => new Map(w.transactions?.map((t) => [t.id, "salary"])),
    pendingTransferSides: async () => new Set(),
    convert: async (amounts): Promise<CashflowConverted> => {
      const values = amounts.map((a) => (w.dropped?.(a.amount) ? null : a.amount));
      return { values, nearestRateCount: 0, unavailableCount: values.filter((v) => v === null).length };
    },
    investmentAccountIds: async () => new Set(),
    transfers: async () => [],
    goalAccounts: async () => [],
    goalMarks: async () => w.marks ?? [],
    goalSpends: async () => new Map(),
    loans: async (_h, options) => {
      w.loanOptions?.push(options);
      return [
        {
          accountId: "loan",
          currency: "EUR",
          ledgerAccountId: "loan-wallet",
          openedOn: "2026-01-01",
          rates: [{ validFrom: null, annualRate: "4.2" }],
        },
      ];
    },
    loanOperations: async (_h, _ids, from, to) =>
      (w.loanOps ?? []).filter((o) => o.date >= from && o.date <= to),
    debtsAt: async (_h, _l, dates) => dates.map(() => eur("120000.00")),
  };
  return { reads, currency: "EUR", today: async () => "2026-11-20" };
}

const op = (
  id: string,
  amount: string,
  date: string,
  fromAccountId?: string | null,
): CashflowLoanOperation => ({
  id,
  accountId: "loan",
  amount: eur(amount),
  date,
  source: "manual",
  ...(fromAccountId === undefined ? {} : { fromAccountId }),
});
const income = (id: string, amount: string, date: string): CashflowTransaction => ({
  id,
  amount: eur(amount),
  date,
  parts: null,
});

describe("#656: BUD-08@PoC FR 4, edge case 4 — a flow with no rate", () => {
  it("BUD-08@PoC EC4: a «Внести» mark with no rate is counted in its month's unavailableFlows, not in the other months'", async () => {
    const report = await cashflowReport(
      deps({
        transactions: [income("pay", "1000", "2026-09-01")],
        marks: [
          { goalId: "g", amount: usd("50"), date: "2026-09-10" },
          { goalId: "g", amount: eur("20"), date: "2026-10-10" },
        ],
        dropped: (m) => m.currency === "USD",
      }),
      H,
      ["2026-09", "2026-10"],
    );
    expect(report.monthFlows.map((f) => f.unavailableCount)).toEqual([1, 0]);
    expect(report.periodFlows.unavailableCount).toBe(1);
    expect(report.monthFlows[0]!.goalContributions).toEqual(eur("0"));
    expect(report.monthFlows[1]!.goalContributions).toEqual(eur("20"));
  });
});

describe("#656: BUD-08@PoC FR 7 — interest and principal of one payment", () => {
  const payment = [op("p", "650.00", "2026-09-05")];
  const principalOnly = (m: Money) => m.amount.toFixed() === "230";

  it("BUD-08@PoC FR 7: the principal over the cap drops the payment's interest with it", async () => {
    const report = await cashflowReport(
      deps({ transactions: [income("pay", "6000", "2026-09-01")], loanOps: payment, dropped: principalOnly }),
      H,
      ["2026-09"],
    );
    expect(report.months[0]!.expenses).toEqual(eur("0"));
    expect(report.monthFlows[0]!.debtRepayment).toEqual(eur("0"));
    expect(report.monthFlows[0]!.unavailableCount).toBe(1);
    // The principal's own count, plus the interest dropped with it.
    expect(report.unavailableCount).toBe(2);
  });

  it("BUD-08@PoC FR 7: the interest over the cap drops the payment's principal with it", async () => {
    const report = await cashflowReport(
      deps({
        transactions: [income("pay", "6000", "2026-09-01")],
        loanOps: payment,
        dropped: (m) => m.amount.toFixed() === "-420",
      }),
      H,
      ["2026-09"],
    );
    expect(report.monthFlows[0]!.debtRepayment).toEqual(eur("0"));
    expect(report.months[0]!.expenses).toEqual(eur("0"));
    expect(report.unavailableCount).toBe(2);
  });

  it("BUD-08@PoC FR 7: two payments on one day are two pairs — dropping the first one's principal keeps the second payment", async () => {
    const report = await cashflowReport(
      deps({
        transactions: [income("pay", "6000", "2026-09-01")],
        loanOps: [op("p1", "650.00", "2026-09-05"), op("p2", "100.00", "2026-09-05")],
        dropped: principalOnly,
      }),
      H,
      ["2026-09"],
    );
    // The first payment (interest 420, principal 230) goes whole; the second (all principal) stays.
    expect(report.months[0]!.expenses).toEqual(eur("0"));
    expect(report.monthFlows[0]!.debtRepayment).toEqual(eur("100"));
    expect(report.unavailableCount).toBe(2);
  });

  it("BUD-08@PoC FR 7: a payment that converts whole is kept whole", async () => {
    const report = await cashflowReport(
      deps({ transactions: [income("pay", "6000", "2026-09-01")], loanOps: payment }),
      H,
      ["2026-09"],
    );
    expect(report.months[0]!.expenses).toEqual(eur("420"));
    expect(report.monthFlows[0]!.debtRepayment).toEqual(eur("230"));
    expect(report.unavailableCount).toBe(0);
  });
});

describe("#656: the 15-digit cap of the converter (the budget's rule)", () => {
  const ports = (): CashflowPorts =>
    ({
      fx: {
        total: async (amounts: readonly { amount: Money }[]) => ({
          items: amounts.map((a) => ({ kind: "rate", value: a.amount })),
          nearestRateCount: 0,
        }),
      },
    }) as unknown as CashflowPorts;
  const digits = (n: number) => `${"9".repeat(n)}.00`;

  it("BUD-08@PoC EC4: 15 integer digits are counted, 16 are left out and counted as unavailable", async () => {
    const out = await cashflowReads(ports()).convert(
      [
        { amount: eur(digits(15)), date: "2026-09-01" },
        { amount: eur(digits(16)), date: "2026-09-01" },
        { amount: eur(`-${digits(15)}`), date: "2026-09-01" },
        { amount: eur(`-${digits(16)}`), date: "2026-09-01" },
      ],
      "EUR",
    );
    expect(out.values.map((v) => v !== null)).toEqual([true, false, true, false]);
    expect(out.unavailableCount).toBe(2);
  });
});

describe("#656: BUD-08@PoC FR 4, FR 12 — a payment from outside the budget", () => {
  const worlds = (from: string | null | undefined) =>
    deps({
      transactions: [income("pay", "6000", "2026-09-01")],
      loanOps: [op("p", "650.00", "2026-09-05", from)],
    });

  it("BUD-08@PoC FR 12: a payment from an account outside the budget is no interest spending and no «Погашення боргу»", async () => {
    const report = await cashflowReport(worlds("savings"), H, ["2026-09"]);
    expect(report.months[0]!.expenses).toEqual(eur("0"));
    expect(report.monthFlows[0]!.debtRepayment).toEqual(eur("0"));
    expect(report.monthFlows[0]!.leftOnAccounts).toEqual(eur("6000"));
  });

  it("BUD-08@PoC FR 4: a payment from a budget account lowers «Залишилось на рахунках»", async () => {
    const report = await cashflowReport(worlds("current"), H, ["2026-09"]);
    expect(report.months[0]!.expenses).toEqual(eur("420"));
    expect(report.monthFlows[0]!.leftOnAccounts).toEqual(eur("5350"));
  });

  it("BUD-08@PoC FR 4: a payment entered on the loan's account (no source account) counts as before", async () => {
    for (const from of [null, undefined]) {
      const report = await cashflowReport(worlds(from), H, ["2026-09"]);
      expect(report.monthFlows[0]!.debtRepayment).toEqual(eur("230"));
    }
  });

  it("BUD-08@PoC FR 12: the payment from outside still counts as the month's first for the interest of the next one", async () => {
    const report = await cashflowReport(
      deps({
        transactions: [income("pay", "6000", "2026-09-01")],
        loanOps: [op("a", "650.00", "2026-09-05", "savings"), op("b", "100.00", "2026-09-20", "current")],
      }),
      H,
      ["2026-09"],
    );
    expect(report.months[0]!.expenses).toEqual(eur("0"));
    expect(report.monthFlows[0]!.debtRepayment).toEqual(eur("100"));
  });
});

describe("#656: BUD-08@PoC — «empty» (row 134)", () => {
  it("BUD-08@PoC criterion «Порожній»: no transaction and no flow — empty", async () => {
    expect((await cashflowReport(deps({}), H, ["2026-09"])).empty).toBe(true);
  });

  it("BUD-08@PoC criterion «Порожній»: a goal mark without a budget-account transaction — not empty", async () => {
    const report = await cashflowReport(
      deps({ marks: [{ goalId: "g", amount: eur("20"), date: "2026-09-10" }] }),
      H,
      ["2026-09"],
    );
    expect(report.empty).toBe(false);
  });

  it("BUD-08@PoC criterion «Порожній»: a loan payment from a budget account without any other transaction — not empty", async () => {
    const report = await cashflowReport(deps({ loanOps: [op("p", "650.00", "2026-09-05", "current")] }), H, [
      "2026-09",
    ]);
    expect(report.empty).toBe(false);
  });
});

describe("#656: BUD-08@PoC FR 7 — closed loans", () => {
  it("BUD-08@PoC FR 7: the report reads the loans with the closed ones; the other readers do not", async () => {
    const seen: ({ closed?: boolean } | undefined)[] = [];
    await cashflowReport(
      deps({ loanOps: [op("p", "650.00", "2026-09-05", "current")], loanOptions: seen }),
      H,
      ["2026-09"],
    );
    expect(seen).toEqual([{ closed: true }]);
  });

  it("BUD-08@PoC FR 7: the loans reader lists closed accounts only when asked", async () => {
    const calls: string[] = [];
    const reads = cashflowFlowReads({
      credit: {
        list: async () => (calls.push("active"), []),
        listWithClosed: async () => (calls.push("all"), []),
      },
    } as unknown as CashflowPorts);
    await reads.loans(H);
    await reads.loans(H, { closed: true });
    expect(calls).toEqual(["active", "all"]);
  });
});
