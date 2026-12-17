import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { checkTerms, checkTermsChange, type LiabilityTerms } from "./index.ts";

/**
 * ACC-06@accounts AC6, owner decision 2026-12-05 (decision «1а» extended to liabilities): a liability's amounts — a
 * loan's monthly payment, a card's credit limit — in HRK only on a day before 2023-01-01 (the day they are entered and
 * apply from). Rates and grace periods carry no currency and are not affected. Synthetic.
 */
const loanInput = { kind: "loan" as const, currency: "HRK", annualRate: "6", monthlyPayment: "1500.00" };
const cardInput = {
  kind: "credit-card" as const,
  currency: "HRK",
  creditLimit: "7500.00",
  gracePeriodDays: 30,
};
const loan: LiabilityTerms = {
  kind: "loan",
  currency: "HRK",
  annualRate: "6",
  monthlyPayment: Money.of("1500.00", "HRK"),
  creditLimit: null,
  gracePeriodDays: null,
  rateVariable: false,
};
const card: LiabilityTerms = {
  ...loan,
  kind: "credit-card",
  monthlyPayment: null,
  creditLimit: Money.of("7500.00", "HRK"),
  gracePeriodDays: 30,
};

describe("ACC-06@accounts AC6 (owner decision 2026-12-05): HRK liabilities", () => {
  it("ACC-06@accounts AC6: a HRK loan's monthly payment and a HRK card's credit limit entered on 2022-12-31 are accepted; on 2023-01-01 and later they are invalid", () => {
    expect(checkTerms(loanInput, "2022-12-31")).toMatchObject({
      terms: { monthlyPayment: loan.monthlyPayment },
    });
    expect(checkTerms(cardInput, "2022-12-31")).toMatchObject({ terms: { creditLimit: card.creditLimit } });
    for (const on of ["2023-01-01", "2026-11-16"]) {
      expect(checkTerms(loanInput, on)).toEqual({ issues: [{ field: "monthlyPayment", issue: "invalid" }] });
      expect(checkTerms(cardInput, on)).toEqual({ issues: [{ field: "creditLimit", issue: "invalid" }] });
    }
    // A card with no limit and a EUR loan carry no HRK amount: accepted on any day.
    expect(checkTerms({ kind: "credit-card", currency: "HRK" }, "2026-11-16")).toHaveProperty("terms");
    expect(checkTerms({ ...loanInput, currency: "EUR" }, "2026-11-16")).toHaveProperty("terms");
  });

  it("ACC-06@accounts AC6: «Реквізити» of a HRK loan or card applying from 2022-12-31 are accepted; from 2023-01-01 and later the new amount is invalid, the rate alone still changes", () => {
    expect(checkTermsChange(loan, { monthlyPayment: "1400.00" }, "2022-12-31")).toEqual({
      terms: { ...loan, monthlyPayment: Money.of("1400", "HRK") },
    });
    expect(checkTermsChange(card, { creditLimit: "8000" }, "2022-12-31")).toEqual({
      terms: { ...card, creditLimit: Money.of("8000", "HRK") },
    });
    for (const on of ["2023-01-01", "2026-11-16"]) {
      expect(checkTermsChange(loan, { monthlyPayment: "1400.00" }, on)).toEqual({
        issues: [{ field: "monthlyPayment", issue: "invalid" }],
      });
      expect(checkTermsChange(card, { creditLimit: "8000" }, on)).toEqual({
        issues: [{ field: "creditLimit", issue: "invalid" }],
      });
      expect(checkTermsChange(loan, { annualRate: "5.5" }, on)).toEqual({
        terms: { ...loan, annualRate: "5.5" },
      });
      expect(checkTermsChange(card, { creditLimit: null }, on)).toEqual({
        terms: { ...card, creditLimit: null },
      });
    }
  });
});

describe("ACC-06@accounts AC6 (owner decision 2026-12-05, п. 3 «а»): an existing HRK liability stays editable while its amount stays the same", () => {
  it("ACC-06@accounts AC6: «Реквізити» resending the HRK amount in effect (by value) from 2023-01-01 is accepted, with or without a new rate", () => {
    for (const on of ["2023-01-01", "2026-11-16"]) {
      expect(checkTermsChange(loan, { monthlyPayment: "1500.00" }, on)).toEqual({ terms: loan });
      expect(checkTermsChange(loan, { monthlyPayment: "1500" }, on)).toEqual({ terms: loan });
      expect(checkTermsChange(loan, { annualRate: "5.5", monthlyPayment: "1500.00" }, on)).toEqual({
        terms: { ...loan, annualRate: "5.5" },
      });
      expect(checkTermsChange(card, { creditLimit: "7500.00" }, on)).toEqual({ terms: card });
    }
  });

  it("ACC-06@accounts AC6: a changed HRK amount from 2023-01-01 is still invalid, also together with a new rate", () => {
    for (const on of ["2023-01-01", "2026-11-16"]) {
      expect(checkTermsChange(loan, { annualRate: "5.5", monthlyPayment: "1500.01" }, on)).toEqual({
        issues: [{ field: "monthlyPayment", issue: "invalid" }],
      });
      expect(checkTermsChange(card, { creditLimit: "7499.99" }, on)).toEqual({
        issues: [{ field: "creditLimit", issue: "invalid" }],
      });
    }
  });

  it("ACC-06@accounts AC6: a new HRK amount from 2023-01-01 is still invalid — a new liability, or an amount the terms in effect do not have", () => {
    expect(checkTerms(loanInput, "2023-01-01")).toEqual({
      issues: [{ field: "monthlyPayment", issue: "invalid" }],
    });
    // A loan after «Кредитна картка» → «Кредит» has no payment yet: the first one entered is new, not the same.
    const fromCard: LiabilityTerms = { ...card, kind: "loan", creditLimit: null, gracePeriodDays: null };
    expect(checkTermsChange(fromCard, { monthlyPayment: "1500.00" }, "2023-01-01")).toEqual({
      issues: [{ field: "monthlyPayment", issue: "invalid" }],
    });
    expect(
      checkTermsChange({ ...card, creditLimit: null }, { creditLimit: "7500.00" }, "2023-01-01"),
    ).toEqual({
      issues: [{ field: "creditLimit", issue: "invalid" }],
    });
  });
});
