import { describe, expect, it } from "vitest";
import { checkStatement } from "./cards.ts";

describe("SEC #2211: what a typed statement is refused for", () => {
  const rules = { currency: "EUR", today: "2026-09-25", earliest: "1900-01-01" };
  const input = {
    statementDate: "2026-09-15",
    dueDate: "2026-10-10",
    balance: { amount: "1840.00", currency: "EUR" },
    minimumPayment: { amount: "40", currency: "EUR" },
  };
  const usd = (amount: string) => ({ amount, currency: "USD" });
  const eur = (amount: string) => ({ amount, currency: "EUR" });

  it.each([
    [{ statementDate: "2026-09-26" }, "statementDate", "in_future"],
    [{ dueDate: "2026-02-30" }, "dueDate", "invalid"],
    [{ dueDate: "2026-09-14" }, "dueDate", "before_statement"],
    [{ balance: usd("1840") }, "balance", "currency_mismatch"],
    [{ minimumPayment: usd("40") }, "minimumPayment", "currency_mismatch"],
    [{ balance: eur("-1") }, "balance", "invalid"],
    [{ minimumPayment: eur("40.001") }, "minimumPayment", "invalid"],
    [{ minimumPayment: eur("1840.01") }, "minimumPayment", "above_balance"],
  ])("FIN-14@accounts FR 3: %j is refused", (change, field, issue) => {
    expect(checkStatement({ ...input, ...change }, rules)).toEqual({ issues: [{ field, issue }] });
  });
});
