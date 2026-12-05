import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { checkTerms, checkTermsChange, sameTerms, termsAsKind, type LiabilityTerms } from "./index.ts";

/**
 * BUD-19@PoC FR 9, EC3 and FIN-01@PoC FR 3 on the liability's side (owner decision 2026-11-29): «Ставка змінна» is a
 * separate field of a loan (a liability), off by default; the rate itself stays in «Ставка, % річних*».
 */
const eur = (amount: string) => Money.of(amount, "EUR");
const loanInput = { kind: "loan", currency: "EUR", annualRate: "9.9", monthlyPayment: "310.00" } as const;
const loan: LiabilityTerms = {
  kind: "loan",
  currency: "EUR",
  annualRate: "9.9",
  monthlyPayment: eur("310.00"),
  creditLimit: null,
  gracePeriodDays: null,
  rateVariable: false,
};

describe("BUD-19@PoC FR 9: the liability's field «Ставка змінна»", () => {
  it("BUD-19@PoC FR 9: a loan without the field is not variable; with it on, it is", () => {
    expect(checkTerms(loanInput, "2026-11-16")).toMatchObject({ terms: { rateVariable: false } });
    expect(checkTerms({ ...loanInput, rateVariable: true }, "2026-11-16")).toMatchObject({
      terms: { rateVariable: true },
    });
    expect(checkTerms({ ...loanInput, rateVariable: null }, "2026-11-16")).toMatchObject({
      terms: { rateVariable: false },
    });
  });

  it("FIN-01@PoC FR 3: «Ставка змінна» is optional and the rate stays required for a loan", () => {
    expect(
      checkTerms(
        { kind: "loan", currency: "EUR", monthlyPayment: "310.00", rateVariable: true },
        "2026-11-16",
      ),
    ).toEqual({
      issues: [{ field: "annualRate", issue: "required" }],
    });
  });

  it("FIN-01@PoC FR 3: a credit card has no «Ставка змінна»: on is refused, off is fine", () => {
    const card = { kind: "credit-card", currency: "EUR", annualRate: "36" } as const;
    expect(checkTerms({ ...card, rateVariable: true }, "2026-11-16")).toEqual({
      issues: [{ field: "rateVariable", issue: "not_allowed" }],
    });
    expect(checkTerms({ ...card, rateVariable: false }, "2026-11-16")).toMatchObject({
      terms: { rateVariable: false },
    });
  });

  it("BUD-19@PoC FR 9: «Реквізити» switch the field of a loan on and off; the same value changes nothing", () => {
    const on = checkTermsChange(loan, { rateVariable: true }, "2026-11-16");
    expect(on).toEqual({ terms: { ...loan, rateVariable: true } });
    expect(sameTerms(loan, { ...loan, rateVariable: true })).toBe(false);
    expect(checkTermsChange({ ...loan, rateVariable: true }, { rateVariable: false }, "2026-11-16")).toEqual({
      terms: loan,
    });
    expect(
      sameTerms(
        loan,
        (checkTermsChange(loan, { rateVariable: false }, "2026-11-16") as { terms: LiabilityTerms }).terms,
      ),
    ).toBe(true);
  });

  it("FIN-01@PoC FR 3: a loan turned into a card drops «Ставка змінна»", () => {
    expect(termsAsKind({ ...loan, rateVariable: true }, "credit-card").rateVariable).toBe(false);
  });
});
