import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { termsAsKind, type LiabilityTerms } from "./index.ts";

/** BUD-19@PoC EC3 (security review of #800): a card's stale «Ставка змінна» (left by the previous code's kind change) never comes back. */
const card: LiabilityTerms = {
  kind: "credit-card",
  currency: "EUR",
  annualRate: "30",
  monthlyPayment: null,
  creditLimit: Money.of("1000", "EUR"),
  gracePeriodDays: 55,
  rateVariable: true,
};

describe("BUD-19@PoC EC3: «Кредитна картка» → «Кредит»", () => {
  it("BUD-19@PoC EC3: a card that becomes a loan has the field off, even with a stale value on the card row", () => {
    expect(termsAsKind(card, "loan").rateVariable).toBe(false);
    const loan = { ...card, kind: "loan", gracePeriodDays: null, creditLimit: null } as const;
    expect(termsAsKind(loan, "loan").rateVariable).toBe(true);
  });
});
