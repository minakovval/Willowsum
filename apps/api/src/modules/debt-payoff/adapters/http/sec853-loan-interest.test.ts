import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { debtSource, type DebtLoanInterest } from "./services.ts";

/**
 * #853 security review (FIN-01@PoC FR 26, BUD-19@PoC FR 1, FR 7): «Борги» adds to each date's journal debt the interest
 * carried at that same date — not today's at last month's end — and only for the space asked and the loan's own wallet.
 * Fake ports; synthetic data.
 */
const eur = (a: string) => Money.of(a, "EUR");
const TODAY = "2026-11-19";

const accounts = {
  list: async () => [
    {
      accountId: "loan",
      kind: "loan",
      name: "Синтетичний кредит",
      subaccounts: [{ currency: "EUR", ledgerAccountId: "loan-wallet", balanceDate: "2026-09-01" }],
    },
    {
      accountId: "card",
      kind: "credit-card",
      name: "Синтетична картка",
      subaccounts: [{ currency: "EUR", ledgerAccountId: "card-wallet", balanceDate: "2026-09-01" }],
    },
  ],
} as never;
const liabilities = { forAccount: async () => null };
const ledger = { balanceAt: async () => eur("12000.00") } as never;

describe("FIN-01@PoC FR 26, BUD-19@PoC FR 7: «Борги» takes each date's own carried interest", () => {
  it("FIN-01@PoC FR 26, BUD-19@PoC FR 7: today 12 120,00 €, last month's end 12 090,00 €, the largest month end 12 120,00 €; the card gets none of the loan's interest", async () => {
    const asked: string[] = [];
    const byDate: Record<string, string> = {
      [TODAY]: "120.00",
      "2026-10-31": "90.00",
      "2026-09-30": "30.00",
    };
    const loanInterest: DebtLoanInterest = {
      async carriedAt(householdId, dates) {
        asked.push(householdId);
        return dates.map((d) => {
          const m = new Map<string, Money>();
          if (byDate[d]) m.set("loan-wallet", eur(byDate[d]!));
          // A card is never a loan: even an amount under its wallet is not added (the kind guard).
          m.set("card-wallet", eur("999.00"));
          return m;
        });
      },
    };
    const debts = await debtSource(accounts, liabilities, ledger, loanInterest).debts("space-1", TODAY);
    expect(asked).toEqual(["space-1"]);
    const loan = debts.find((d) => d.accountId === "loan")!;
    expect([loan.balance, loan.balanceLastMonth, loan.startBalance].map((m) => m.toDecimalString())).toEqual([
      "12120",
      "12090",
      "12120",
    ]);
    const card = debts.find((d) => d.accountId === "card")!;
    expect(card.balance.toDecimalString()).toBe("12000");
  });
});
