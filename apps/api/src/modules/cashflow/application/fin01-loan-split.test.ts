import { Decimal, Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import type { CashflowCategory } from "../domain/index.ts";
import {
  carriedLoanInterest,
  loanAmounts,
  type CashflowFlowReads,
  type CashflowLoanOperation,
  type CashflowReads,
} from "./index.ts";

/**
 * FIN-01@PoC FR 26, AC 19–21: a payment to a «Кредит» account is split into the interest (spending in «Відсотки за
 * кредитами») and the debt's decrease, and the loan's debt holds the split: the journal lowers the debt by the whole
 * payment, so the interest calculated and not in the journal (`carriedLoanInterest`) is what the debt shown by
 * `accounts` adds back. The API path is in test/fin01-loan-split.it.test.ts. Amounts in cents; synthetic data.
 */
const eur = (cents: number) => Money.of(new Decimal(cents).div(100), "EUR");
/** An amount in cents, as a string; undefined stays undefined. */
const minor = (m: Money | undefined) => (m === undefined ? undefined : m.amount.times(100).toFixed(0));

const categories = new Map<string, CashflowCategory>(
  (
    [
      { id: "groceries", kind: "expense", state: "active", mergedInto: null, systemKey: null },
      { id: "interest", kind: "expense", state: "active", mergedInto: null, systemKey: "loan-interest" },
    ] as const
  ).map((c) => [c.id, c] as const),
);

interface Setup {
  readonly annualRate?: string | null;
  /** The journal's debt (owed, positive) at the end of the day before every date asked; cents. */
  readonly debt?: number;
  readonly operations: readonly CashflowLoanOperation[];
  /** Operation id → category id (categorization). */
  readonly categoryOf?: ReadonlyMap<string, string>;
  /** Sides of proposed pairs still awaiting confirmation (transfer-matching). */
  readonly pending?: ReadonlySet<string>;
  readonly adjustedOn?: string | null;
}

type Reads = CashflowFlowReads & Pick<CashflowReads, "categoriesOf" | "categories" | "pendingTransferSides">;

function reads(setup: Setup, asked: string[] = []): Reads {
  const annualRate = setup.annualRate === undefined ? "6" : setup.annualRate;
  return {
    investmentAccountIds: async () => new Set<string>(),
    transfers: async () => [],
    goalAccounts: async () => [],
    goalMarks: async () => [],
    goalSpends: async () => new Map(),
    categories: async () => [...categories.values()],
    categoriesOf: async (_h, ids) =>
      new Map([...(setup.categoryOf ?? new Map<string, string>())].filter(([id]) => ids.includes(id))),
    pendingTransferSides: async () => setup.pending ?? new Set<string>(),
    loans: async () => [
      {
        accountId: "loan",
        currency: "EUR",
        ledgerAccountId: "loan-wallet",
        openedOn: "2026-01-01",
        adjustedOn: setup.adjustedOn ?? null,
        rates: [{ validFrom: null, annualRate }],
      },
    ],
    loanOperations: async (_h, _ids, from, to) => {
      asked.push(`${from}..${to}`);
      return setup.operations.filter((o) => o.date >= from && o.date <= to);
    },
    debtsAt: async (_h, _l, dates) => dates.map(() => eur(setup.debt ?? 1_200_000)),
  };
}

const op = (
  id: string,
  cents: number,
  date: string,
  source: "manual" | "imported" = "manual",
): CashflowLoanOperation => ({ id, accountId: "loan", amount: eur(cents), date, source });

const TODAY = "2026-11-19";

describe("FIN-01@PoC FR 26: the interest of a loan payment and the debt it leaves", () => {
  it("FIN-01@PoC AC 19: 12 000,00 € at 6 %, the month's first confirmed transfer of 650,00 € — 60,00 € of spending in «Відсотки за кредитами», the debt lowered by 590,00 € (60,00 € the journal lacks) (FLW-19@PoC FR 6, AC5)", async () => {
    const r = reads({ operations: [op("credit", 65_000, "2026-09-05")] });
    const split = await loanAmounts(
      r,
      "space-1",
      "2026-09-01",
      "2026-09-30",
      async () => new Set(),
      categories,
    );
    expect(split.spending.map((s) => [s.categoryId, minor(s.amount), s.date])).toEqual([
      ["interest", "-6000", "2026-09-05"],
    ]);
    expect(split.principal.map((p) => minor(p.amount))).toEqual(["59000"]);
    // The journal lowered the debt by 650,00 € to 11 350,00 €; with the 60,00 € it lacks: 11 410,00 €.
    const carried = await carriedLoanInterest(r, "space-1", TODAY);
    expect(minor(carried.get("loan-wallet"))).toBe("6000");
    expect(minor(eur(1_200_000 - 65_000).plus(carried.get("loan-wallet")!))).toBe("1141000");
  });

  it("FIN-01@PoC AC 20: 12 000,00 € at 6 %, the month's first payment of 40,00 € — 60,00 € of spending in «Відсотки за кредитами», the debt grows by 20,00 € to 12 020,00 €", async () => {
    const r = reads({ operations: [op("payment", 4_000, "2026-09-05")] });
    const split = await loanAmounts(
      r,
      "space-1",
      "2026-09-01",
      "2026-09-30",
      async () => new Set(),
      categories,
    );
    expect(split.spending.map((s) => [s.categoryId, minor(s.amount)])).toEqual([["interest", "-6000"]]);
    // The whole payment pays interest, the unpaid 20,00 € of it is added to the debt.
    expect(split.principal.map((p) => minor(p.amount))).toEqual(["-2000"]);
    const carried = await carriedLoanInterest(r, "space-1", TODAY);
    expect(minor(eur(1_200_000 - 4_000).plus(carried.get("loan-wallet")!))).toBe("1202000");
  });

  it("FIN-01@PoC AC 21: a payment of 650,00 € split into 60,00 € and 590,00 €, then the bank's interest of that month imported in «Відсотки за кредитами», 58,00 € — the 60,00 € cancelled, the whole 650,00 € lowers the debt, 58,00 € from the bank is the spending", async () => {
    const operations = [op("payment", 65_000, "2026-09-05")];
    const before = reads({ operations });
    expect(minor((await carriedLoanInterest(before, "space-1", TODAY)).get("loan-wallet"))).toBe("6000");
    // Imported later, dated in the same month.
    const after = reads({
      operations: [...operations, op("bank", -5_800, "2026-09-30", "imported")],
      categoryOf: new Map([["bank", "interest"]]),
    });
    const split = await loanAmounts(
      after,
      "space-1",
      "2026-09-01",
      "2026-09-30",
      async () => new Set(),
      categories,
    );
    expect(split.spending.map((s) => [s.categoryId, minor(s.amount)])).toEqual([["interest", "-5800"]]);
    expect(split.principal.map((p) => minor(p.amount))).toEqual(["65000"]);
    // Nothing calculated is left: the journal's 12 000 − 650 + 58 = 11 408,00 € is the debt.
    expect((await carriedLoanInterest(after, "space-1", TODAY)).get("loan-wallet")).toBeUndefined();
    // A second read gives the same: the cancellation is not a change that could be applied twice.
    expect((await carriedLoanInterest(after, "space-1", TODAY)).get("loan-wallet")).toBeUndefined();
  });

  it("FIN-01@PoC FR 26: the interest is rounded to the cent half to even — 12 345,00 € at 6 % is 61,725 € → 61,72 €, 12 347,00 € is 61,735 € → 61,74 €", async () => {
    const operations = [op("payment", 65_000, "2026-09-05")];
    expect(
      minor(
        (await carriedLoanInterest(reads({ operations, debt: 1_234_500 }), "space-1", TODAY)).get(
          "loan-wallet",
        ),
      ),
    ).toBe("6172");
    expect(
      minor(
        (await carriedLoanInterest(reads({ operations, debt: 1_234_700 }), "space-1", TODAY)).get(
          "loan-wallet",
        ),
      ),
    ).toBe("6174");
  });

  it("FIN-01@PoC FR 26: only the month's first payment is split — another payment that month lowers the debt in full; the next month's interest is on the debt the split left", async () => {
    const r = reads({
      operations: [
        op("first", 65_000, "2026-09-05"),
        op("second", 30_000, "2026-09-20"),
        op("october", 65_000, "2026-10-05"),
      ],
      // The journal before October's payment: 12 000 − 650 − 300 = 11 050,00 €.
      debt: 1_200_000,
    });
    const split = await loanAmounts(
      r,
      "space-1",
      "2026-09-01",
      "2026-09-30",
      async () => new Set(),
      categories,
    );
    expect(split.principal.map((p) => minor(p.amount))).toEqual(["59000", "30000"]);
    expect(minor((await carriedLoanInterest(r, "space-1", TODAY)).get("loan-wallet"))).toBe(
      // September 60,00 €; October on (12 000,00 + 60,00) × 6 % ÷ 12 = 60,30 €.
      "12030",
    );
  });

  it("FIN-01@PoC FR 26: without a rate no payment is split — nothing calculated, the whole payment lowers the debt", async () => {
    const r = reads({ annualRate: null, operations: [op("payment", 65_000, "2026-09-05")] });
    expect((await carriedLoanInterest(r, "space-1", TODAY)).get("loan-wallet")).toBeUndefined();
  });

  it("FIN-01@PoC FR 26: the credit side of a proposed pair is not a payment until the pair is confirmed — nothing is split", async () => {
    const operations = [op("credit", 65_000, "2026-09-05")];
    const pending = reads({ operations, pending: new Set(["credit"]) });
    expect((await carriedLoanInterest(pending, "space-1", TODAY)).get("loan-wallet")).toBeUndefined();
    const confirmed = reads({ operations });
    expect(minor((await carriedLoanInterest(confirmed, "space-1", TODAY)).get("loan-wallet"))).toBe("6000");
  });

  it("FIN-01@PoC FR 26: «Оновити залишок» puts the real debt in the journal — interest calculated for payments on or before its date is no longer added, later interest is", async () => {
    const operations = [op("september", 65_000, "2026-09-05"), op("october", 65_000, "2026-10-05")];
    const r = reads({ operations, adjustedOn: "2026-09-30" });
    // Only October's: 12 000,00 × 6 % ÷ 12 = 60,00 € (the journal's debt before it is the stub's 12 000,00 €).
    expect(minor((await carriedLoanInterest(r, "space-1", TODAY)).get("loan-wallet"))).toBe("6000");
  });

  it("FIN-01@PoC FR 26: payments after today are not read; a space without loans reads no operations", async () => {
    const asked: string[] = [];
    const r = reads({ operations: [op("payment", 65_000, "2026-12-05")] }, asked);
    expect((await carriedLoanInterest(r, "space-1", TODAY)).get("loan-wallet")).toBeUndefined();
    expect(asked).toEqual([`2026-01-01..${TODAY}`]);
    const none: Reads = { ...r, loans: async () => [], loanOperations: async () => expect.fail("no read") };
    expect((await carriedLoanInterest(none, "space-1", TODAY)).size).toBe(0);
  });
});
