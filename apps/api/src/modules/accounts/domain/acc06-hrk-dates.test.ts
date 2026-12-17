import { describe, expect, it } from "vitest";
import { checkAddedCurrency, checkNewAccount, type NewAccountInput } from "./index.ts";

/** ACC-06@accounts AC6, owner decision 2026-12-04 («1а»): a HRK balance only with a date before 2023-01-01. */
const TODAY = "2026-11-17";
const hrk = (balanceDate: string): NewAccountInput => ({
  kind: "current",
  name: "Синтетичний",
  balance: { amount: "100.00", currency: "HRK" },
  balanceDate,
});
const issues = (input: NewAccountInput) => {
  const r = checkNewAccount(input, TODAY);
  return "issues" in r ? r.issues : [];
};

describe("ACC-06@accounts AC6 (owner decision 2026-12-04, «1а»): HRK balances of accounts", () => {
  it("ACC-06@accounts AC6: a new account's HRK balance on 2022-12-31 is accepted; on 2023-01-01 and later it is an invalid currency", () => {
    expect(issues(hrk("2022-12-31"))).toEqual([]);
    expect(issues(hrk("2023-01-01"))).toEqual([{ field: "balance.currency", issue: "invalid" }]);
    expect(issues(hrk("2026-11-01"))).toEqual([{ field: "balance.currency", issue: "invalid" }]);
    const extra = (date: string) =>
      issues({
        ...hrk("2022-12-01"),
        balance: { amount: "1.00", currency: "EUR" },
        extraCurrencies: [{ amount: "5.00", currency: "HRK", date }],
      });
    expect(extra("2022-12-31")).toEqual([]);
    expect(extra("2023-01-01")).toEqual([{ field: "extraCurrencies.0.currency", issue: "invalid" }]);
  });

  it("ACC-06@accounts AC6: a HRK currency added to an account on 2022-12-31 is accepted; on 2023-01-01 and later it is an invalid currency", () => {
    const add = (date: string) =>
      checkAddedCurrency(
        { kind: "current", openedOn: "2022-01-10" },
        ["EUR"],
        { currency: "HRK", amount: "0", date },
        TODAY,
      );
    expect(add("2022-12-31")).toHaveProperty("opening");
    expect(add("2023-01-01")).toEqual({ issues: [{ field: "currency", issue: "invalid" }] });
    expect(add("2025-05-05")).toEqual({ issues: [{ field: "currency", issue: "invalid" }] });
  });
});
