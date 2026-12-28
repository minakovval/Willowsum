import { describe, expect, it } from "vitest";
import { AmountOutOfRangeError, Money } from "@willowsum/domain-kernel";
import { createBudgetObligations, loanDue } from "./obligations.ts";

/**
 * Wave 4 row 9 (#588 items 3 and 5): a repaid loan adds no monthly payment, the last payment is no more than the debt
 * left, and the regular incomes' own conversion failing (`incomeSum`) leaves only their figure out. Fake ports; the live
 * adapter: test/bud03a-obligations.it.test.ts.
 */
const eur = (a: string) => Money.of(a, "EUR");
const usd = (a: string) => Money.of(a, "USD");
const wallet = (ledgerAccountId: string, currency = "EUR") => ({
  id: `s-${ledgerAccountId}`,
  currency,
  ledgerAccountId,
  balanceDate: "2026-01-01",
});

describe("#588 item 3: loanDue — the payment a loan's month owes", () => {
  const loan = { subaccounts: [wallet("j1")] };

  it("BUD-03@poc FR 5: a loan whose debt is 0 is repaid — no monthly payment", () => {
    expect(loanDue(loan, eur("250"), new Map([["j1", eur("0")]]))).toBeNull();
  });

  it("BUD-03@poc FR 5: an overpaid loan (debt below 0) adds no monthly payment either", () => {
    expect(loanDue(loan, eur("250"), new Map([["j1", eur("-0.01")]]))).toBeNull();
  });

  it("BUD-03@poc FR 5: a cent of debt left keeps the loan — its last payment is that cent", () => {
    expect(loanDue(loan, eur("250"), new Map([["j1", eur("0.01")]]))).toEqual(eur("0.01"));
  });

  it("BUD-03@poc FR 5: the debt left below the payment is the last payment; equal to it or above — the payment", () => {
    expect(loanDue(loan, eur("250"), new Map([["j1", eur("249.99")]]))).toEqual(eur("249.99"));
    expect(loanDue(loan, eur("250"), new Map([["j1", eur("250")]]))).toEqual(eur("250"));
    expect(loanDue(loan, eur("250"), new Map([["j1", eur("250.01")]]))).toEqual(eur("250"));
  });

  it("BUD-03@poc FR 5: the debt in another currency than the payment never caps it", () => {
    const uah = { subaccounts: [wallet("j1", "UAH")] };
    expect(loanDue(uah, eur("250"), new Map([["j1", Money.of("100", "UAH")]]))).toEqual(eur("250"));
  });

  it("BUD-03@poc FR 5: two wallets — repaid only when both are; debt on both never caps the payment", () => {
    const two = { subaccounts: [wallet("j1"), wallet("j2", "USD")] };
    expect(
      loanDue(
        two,
        eur("250"),
        new Map([
          ["j1", eur("0")],
          ["j2", usd("0")],
        ]),
      ),
    ).toBeNull();
    expect(
      loanDue(
        two,
        eur("250"),
        new Map([
          ["j1", eur("0")],
          ["j2", usd("10")],
        ]),
      ),
    ).toEqual(eur("250"));
    expect(
      loanDue(
        two,
        eur("250"),
        new Map([
          ["j1", eur("100")],
          ["j2", usd("10")],
        ]),
      ),
    ).toEqual(eur("250"));
    expect(
      loanDue(
        two,
        eur("250"),
        new Map([
          ["j1", eur("100")],
          ["j2", usd("0")],
        ]),
      ),
    ).toEqual(eur("100"));
  });

  it("BUD-03@poc FR 5: no wallet or a wallet without a debt read — the payment in full", () => {
    expect(loanDue({ subaccounts: [] }, eur("250"), new Map())).toEqual(eur("250"));
    const two = { subaccounts: [wallet("j1"), wallet("j2")] };
    expect(loanDue(two, eur("250"), new Map([["j1", eur("0")]]))).toEqual(eur("250"));
  });
});

/** The adapter with one loan of 250 € on wallet `j1`, its debt and carried interest as given. */
function adapter(o: {
  journal?: Money;
  interest?: Money | null;
  today?: string;
  incomes?: Money[];
  incomeFxError?: Error;
  withDebts?: boolean;
  payment?: Money | null;
  paid?: boolean;
}) {
  const asked: unknown[] = [];
  const inner = createBudgetObligations({
    recurring: {
      chargesIn: async () =>
        (o.incomes ?? []).map((expected, i) => ({
          paymentId: `i${i}`,
          type: "income" as const,
          categoryId: null,
          dueOn: "2026-11-25",
          expected,
          status: "expected" as const,
          overdueDays: null,
        })),
    },
    credit: {
      list: async () => [{ accountId: "a1", kind: "loan", name: "x", subaccounts: [wallet("j1")] }],
    },
    liabilities: {
      forAccount: async (_h, accountId) => ({
        id: `l-${accountId}`,
        accountId,
        kind: "loan",
        currency: "EUR",
        annualRate: "10",
        monthlyPayment: o.payment === undefined ? eur("250") : o.payment,
        creditLimit: null,
        gracePeriodDays: null,
        rateVariable: false,
      }),
    },
    payments: {
      paidIn: async () => new Set<string>(o.paid ? ["a1"] : []),
      totalsIn: async () => new Map(),
    },
    fx: {
      total: async (amounts, currency) => {
        // The loans' and charges' call has EUR only; the incomes' call fails when asked to.
        if (o.incomeFxError && amounts.some((a) => a.amount.currency === "USD")) throw o.incomeFxError;
        return {
          currency: currency ?? "EUR",
          total: null,
          approximate: false,
          nearestRateCount: 0,
          staleRateCount: 0,
          unavailableCount: 0,
          restricted: false,
          items: amounts.map((a) => ({
            kind: "reporting-currency" as const,
            original: a.amount,
            value: a.amount,
          })),
        };
      },
    },
    ...(o.withDebts === false
      ? {}
      : {
          debts: {
            ledger: {
              balanceAt: async (householdId: string, accountId: string, date: string) => {
                asked.push(["balanceAt", householdId, accountId, date]);
                return o.journal ?? eur("9000");
              },
            },
            interest: {
              carriedAt: async (householdId: string, dates: readonly string[]) => {
                asked.push(["carriedAt", householdId, dates]);
                return dates.map(() => new Map(o.interest ? [["j1", o.interest]] : []));
              },
            },
          },
        }),
  });
  // The caller (the budget operation) reads `today(space)` once and passes it in; the test's `today` is that date.
  const port = {
    month: (householdId: string, period: string, currency: string, from?: string) =>
      inner.month(householdId, period, currency, from, o.today ?? "2026-11-18"),
  };
  return { port, asked };
}

const minimums = async (p: ReturnType<typeof adapter>["port"], period = "2026-11") =>
  (await p.month("h", period, "EUR"))!.debtMinimums.map((d) => [d.accountId, d.amount.toDecimalString()]);

describe("#588 item 3: the adapter reads the loans' debt", () => {
  it("BUD-03@poc FR 5: a repaid loan (debt 0 in the journal, no interest carried) adds no monthly payment", async () => {
    expect(await minimums(adapter({ journal: eur("0") }).port)).toEqual([]);
  });

  it("BUD-03@poc FR 5: interest carried on a journal at 0 is still owed — it is the last payment (FIN-01@poc FR 26)", async () => {
    expect(await minimums(adapter({ journal: eur("0"), interest: eur("5.25") }).port)).toEqual([
      ["a1", "5.25"],
    ]);
  });

  it("BUD-03@poc FR 5: carried interest in another currency than the wallet is not added", async () => {
    expect(await minimums(adapter({ journal: eur("0"), interest: usd("5") }).port)).toEqual([]);
  });

  it("BUD-03@poc FR 5: a loan with debt left above its payment adds the payment in full", async () => {
    expect(await minimums(adapter({}).port)).toEqual([["a1", "250"]]);
  });

  it("BUD-03@poc FR 5: the debt is read on the space's today in the current and a later month, on the last day of an earlier month", async () => {
    const now = adapter({ today: "2026-11-18" });
    await minimums(now.port, "2026-11");
    await minimums(now.port, "2026-12");
    await minimums(now.port, "2026-10");
    expect(now.asked.filter((a) => (a as unknown[])[0] === "balanceAt")).toEqual([
      ["balanceAt", "h", "j1", "2026-11-18"],
      ["balanceAt", "h", "j1", "2026-11-18"],
      ["balanceAt", "h", "j1", "2026-10-31"],
    ]);
    expect(now.asked.filter((a) => (a as unknown[])[0] === "carriedAt")).toEqual([
      ["carriedAt", "h", ["2026-11-18"]],
      ["carriedAt", "h", ["2026-11-18"]],
      ["carriedAt", "h", ["2026-10-31"]],
    ]);
    // Today the month's last day: that day.
    const last = adapter({ today: "2026-11-30" });
    await minimums(last.port, "2026-11");
    expect(last.asked.filter((a) => (a as unknown[])[0] === "balanceAt")).toEqual([
      ["balanceAt", "h", "j1", "2026-11-30"],
    ]);
  });

  it("BUD-03@poc FR 5: a loan paid in the month keeps its payment as a paid minimum, even when that payment repaid it", async () => {
    // Owner decision 2026-12-28: its debt is read now — what the paid month holds back depends on it.
    const { port, asked } = adapter({ journal: eur("0"), paid: true });
    const o = await port.month("h", "2026-11", "EUR");
    expect(o!.debtMinimums.map((d) => [d.accountId, d.amount.toDecimalString(), d.paid])).toEqual([
      ["a1", "250", true],
    ]);
    expect(asked.map((a) => (a as unknown[])[0])).toEqual(["carriedAt", "balanceAt"]);
  });

  it("BUD-03@poc FR 5: without the debts port (a test's server) the payment counts in full, as before", async () => {
    const { port, asked } = adapter({ journal: eur("0"), withDebts: false });
    expect(await minimums(port)).toEqual([["a1", "250"]]);
    expect(asked).toEqual([]);
  });

  it("BUD-03@poc FR 5: a loan without a monthly payment reads no debt and no today", async () => {
    const { port, asked } = adapter({ payment: null });
    expect(await minimums(port)).toEqual([]);
    expect(asked).toEqual([]);
  });
});

describe("#588 item 5: the regular incomes' own conversion (`incomeSum`)", () => {
  it("BUD-03@poc EC4: the incomes' conversion leaving the money type gives no income figure (null) — the rest of the month stays", async () => {
    const o = await adapter({ incomes: [usd("100")], incomeFxError: new AmountOutOfRangeError() }).port.month(
      "h",
      "2026-11",
      "EUR",
    );
    expect(o).not.toBeNull();
    expect(o!.incomeExpected).toBeNull();
    expect(o!.incomeApproximate).toBe(false);
    expect(o!.debtMinimums.map((d) => d.amount.toDecimalString())).toEqual(["250"]);
  });

  it("BUD-03@poc EC4: any other failure of the incomes' conversion is thrown, never read as no income", async () => {
    await expect(
      adapter({ incomes: [usd("100")], incomeFxError: new Error("rates are down") }).port.month(
        "h",
        "2026-11",
        "EUR",
      ),
    ).rejects.toThrow("rates are down");
  });

  it("BUD-03@poc FR 3: no income still expected — 0, exact, without asking the rates", async () => {
    const o = await adapter({ incomes: [], incomeFxError: new Error("never asked") }).port.month(
      "h",
      "2026-11",
      "EUR",
    );
    expect(o!.incomeExpected).toEqual(eur("0"));
    expect(o!.incomeApproximate).toBe(false);
  });
});
