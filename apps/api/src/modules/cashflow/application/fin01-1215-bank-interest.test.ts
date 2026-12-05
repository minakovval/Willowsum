import { Decimal, Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import type { CashflowCategory } from "../domain/index.ts";
import {
  carriedLoanInterestAt,
  loanSpending,
  type CashflowFlowReads,
  type CashflowLoanOperation,
  type CashflowReads,
} from "./index.ts";

/**
 * FIN-01@PoC FR 26, #1215 (Рішення власника 2026-12-05: схвалено а)): where an imported loan statement has the bank's
 * own interest rows for a month, they replace the calculated interest of that month; a debit imported on the «Кредит»
 * account counts as such a row whatever its category (the BBVA «INTERESES PRÉSTAMO» rows are not categorised). A month
 * without one is calculated as before. «Кредит» 12 000,00 € at 6 %, the journal's debt before each payment 12 000,00 €
 * (a stub). Amounts in cents; synthetic data.
 */
const eur = (cents: number) => Money.of(new Decimal(cents).div(100), "EUR");
const minor = (m: Money | undefined) => (m === undefined ? undefined : m.amount.times(100).toFixed(0));

const categories = new Map<string, CashflowCategory>(
  (
    [
      { id: "interest", kind: "expense", state: "active", mergedInto: null, systemKey: "loan-interest" },
      { id: "fees", kind: "expense", state: "active", mergedInto: null, systemKey: null },
    ] as const
  ).map((c) => [c.id, c] as const),
);

type Reads = CashflowFlowReads &
  Pick<CashflowReads, "accountIds" | "categoriesOf" | "categories" | "pendingTransferSides">;

function reads(
  operations: readonly CashflowLoanOperation[],
  own: ReadonlyMap<string, string> = new Map(),
  pending: ReadonlySet<string> = new Set(),
): Reads {
  return {
    accountIds: async () => ["current"],
    investmentAccountIds: async () => new Set<string>(),
    transfers: async () => [],
    goalAccounts: async () => [],
    goalMarks: async () => [],
    goalSpends: async () => new Map(),
    categories: async () => [...categories.values()],
    categoriesOf: async () => own,
    pendingTransferSides: async () => pending,
    loans: async () => [
      {
        accountId: "loan",
        currency: "EUR",
        ledgerAccountId: "loan-wallet",
        openedOn: "2026-01-01",
        adjustedOn: null,
        rates: [{ validFrom: null, annualRate: "6" }],
      },
    ],
    loanOperations: async (_h, _ids, from, to) => operations.filter((o) => o.date >= from && o.date <= to),
    debtsAt: async (_h, _l, dates) => dates.map(() => eur(1_200_000)),
  };
}

const op = (
  id: string,
  cents: number,
  date: string,
  source: "manual" | "imported" = "imported",
  transfer = false,
): CashflowLoanOperation => ({ id, accountId: "loan", amount: eur(cents), date, source, transfer });

const statement = [
  op("sep-interest", -6_000, "2026-09-01"),
  op("sep-payment", 65_000, "2026-09-01"),
  op("oct-interest", -5_705, "2026-10-01"),
  op("oct-payment", 65_000, "2026-10-01"),
];

const carried = async (r: Reads, dates: string[]) =>
  (await carriedLoanInterestAt(r, "space-1", dates)).map((m) => minor(m.get("loan-wallet")));

describe("FIN-01@PoC FR 26 (#1215, owner decision 2026-12-05 а)): the bank's interest rows of a statement replace the calculated interest", () => {
  it("FIN-01@PoC FR 26: a loan statement with an uncategorised interest row every month — no calculated interest, so the debt is the journal's (the statement's closing balance)", async () => {
    expect(await carried(reads(statement), ["2026-09-30", "2026-10-31"])).toEqual([undefined, undefined]);
    const spending = await loanSpending(reads(statement), "space-1", "2026-09-01", "2026-10-31");
    // The bank's rows, as they are categorised (none), not calculated; no calculated amount next to them.
    expect(spending.map((s) => [s.categoryId, minor(s.amount), s.date, s.calculated])).toEqual([
      [null, "-6000", "2026-09-01", false],
      [null, "-5705", "2026-10-01", false],
    ]);
  });

  it("FIN-01@PoC FR 26: a period without the bank's rows — the interest is calculated as before", async () => {
    const payments = [op("sep-payment", 65_000, "2026-09-05"), op("oct-payment", 65_000, "2026-10-05")];
    // 60,00 in September; October on 12 000,00 + 60,00: 60,30.
    expect(await carried(reads(payments), ["2026-09-30", "2026-10-31"])).toEqual(["6000", "12030"]);
  });

  it("FIN-01@PoC FR 26: a mixed range — September with the bank's row is not calculated, October without one is, November with one again is not", async () => {
    const ops = [
      op("sep-interest", -6_000, "2026-09-01"),
      op("sep-payment", 65_000, "2026-09-01"),
      op("oct-payment", 65_000, "2026-10-05"),
      op("nov-interest", -5_500, "2026-11-01"),
      op("nov-payment", 65_000, "2026-11-01"),
    ];
    // Only October's 60,00 (on the journal's 12 000,00) is carried; November's bank row does not cancel it.
    expect(await carried(reads(ops), ["2026-09-30", "2026-10-31", "2026-11-30"])).toEqual([
      undefined,
      "6000",
      "6000",
    ]);
    const spending = await loanSpending(reads(ops), "space-1", "2026-09-01", "2026-11-30");
    expect(spending.map((s) => [s.categoryId, minor(s.amount), s.date, s.calculated])).toEqual([
      [null, "-6000", "2026-09-01", false],
      ["interest", "-6000", "2026-10-05", true],
      [null, "-5500", "2026-11-01", false],
    ]);
  });

  it("FIN-01@PoC FR 26: the bank's row keeps the category it has — in «Відсотки за кредитами» or another — and still replaces the calculation", async () => {
    const ops = [op("sep-interest", -6_000, "2026-09-01"), op("sep-payment", 65_000, "2026-09-05")];
    for (const category of ["interest", "fees"]) {
      const r = reads(ops, new Map([["sep-interest", category]]));
      expect(await carried(r, ["2026-09-30"])).toEqual([undefined]);
      const spending = await loanSpending(r, "space-1", "2026-09-01", "2026-09-30");
      expect(spending.map((s) => [s.categoryId, minor(s.amount), s.calculated])).toEqual([
        [category, "-6000", false],
      ]);
    }
  });

  it("FIN-01@PoC FR 26: not the bank's — a debit entered by hand, a side of a transfer and a side of a proposed pair leave the month calculated", async () => {
    const payment = op("sep-payment", 65_000, "2026-09-05");
    for (const [debit, pending] of [
      [op("manual", -6_000, "2026-09-01", "manual"), new Set<string>()],
      [op("transfer", -6_000, "2026-09-01", "imported", true), new Set<string>()],
      [op("proposed", -6_000, "2026-09-01"), new Set(["proposed"])],
    ] as const) {
      expect(await carried(reads([debit, payment], new Map(), pending), ["2026-09-30"]), debit.id).toEqual([
        "6000",
      ]);
    }
  });
});
