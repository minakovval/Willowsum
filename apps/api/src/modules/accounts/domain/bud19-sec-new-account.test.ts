import { describe, expect, it } from "vitest";
import { checkNewAccount, type NewAccountInput } from "./index.ts";

/** BUD-19@PoC FR 9, EC3 (security review of #800): «Ставка змінна» is refused on the accounts side for every non-loan kind. */
const TODAY = "2026-11-17";
const base: NewAccountInput = {
  kind: "credit-card",
  name: "Synthetic card",
  institution: { name: "ПриватБанк", country: "UA" },
  balance: { amount: "100.00", currency: "EUR" },
  balanceDate: "2026-11-01",
};
const issues = (input: Partial<NewAccountInput>) => {
  const result = checkNewAccount({ ...base, ...input } as NewAccountInput, TODAY);
  return "issues" in result ? result.issues : [];
};

describe("BUD-19@PoC EC3: «Ставка змінна» only on a loan, checked by accounts", () => {
  it("BUD-19@PoC EC3: on a credit card, a current account or a deposit the field on is not_allowed; off is accepted", () => {
    for (const kind of ["credit-card", "current", "deposit"] as const) {
      expect(issues({ kind, rateVariable: true })).toContainEqual({
        field: "rateVariable",
        issue: "not_allowed",
      });
      expect(issues({ kind, rateVariable: false })).not.toContainEqual(
        expect.objectContaining({ field: "rateVariable" }),
      );
    }
  });
});

describe("ARC-03@PoC FR 4: a new loan's hand-off stays readable by the previous worker", () => {
  it("ARC-03@PoC FR 4: a loan without «Ставка змінна» hands over terms without the field (the previous job schema is strict)", () => {
    const loan = { kind: "loan", annualRate: "9.9", monthlyPayment: "310.00" } as const;
    const off = checkNewAccount({ ...base, ...loan } as NewAccountInput, TODAY);
    const offFalse = checkNewAccount({ ...base, ...loan, rateVariable: false } as NewAccountInput, TODAY);
    const on = checkNewAccount({ ...base, ...loan, rateVariable: true } as NewAccountInput, TODAY);
    for (const r of [off, offFalse]) {
      expect("account" in r && r.account.liability).toBeTruthy();
      if ("account" in r) expect(Object.keys(r.account.liability!)).not.toContain("rateVariable");
    }
    expect("account" in on && on.account.liability).toMatchObject({ rateVariable: true });
  });
});
