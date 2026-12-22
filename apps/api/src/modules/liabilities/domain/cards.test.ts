import { describe, expect, it } from "vitest";
import { Money } from "@willowsum/domain-kernel";
import { checkStatement, statementStatus, utilisationPercent, type CardStatement } from "./cards.ts";

const eur = (amount: string) => Money.of(amount, "EUR");

describe("FIN-14@accounts: utilisation", () => {
  it("FIN-14@accounts FR 6: the whole percent is half up; none without a limit or with a limit of 0", () => {
    expect(utilisationPercent(eur("3200"), eur("10000"))).toBe(32);
    expect(utilisationPercent(eur("5"), eur("1000"))).toBe(1);
    expect(utilisationPercent(eur("4.999999999999999999"), eur("1000"))).toBe(0);
    expect(utilisationPercent(eur("1500"), eur("1000"))).toBe(150);
    expect(utilisationPercent(eur("100"), null)).toBeNull();
    expect(utilisationPercent(eur("100"), eur("0"))).toBeNull();
  });

  it("FIN-14@accounts FR 9: an overpaid card is 0 %", () => {
    expect(utilisationPercent(eur("-120"), eur("1000"))).toBe(0);
  });
});

describe("FIN-14@accounts: the statement's state", () => {
  const statement: CardStatement = {
    statementDate: "2026-09-15",
    dueDate: "2026-10-10",
    balance: eur("1840"),
    minimumPayment: eur("40"),
  };

  it("FIN-14@accounts FR 3: unpaid, partly paid and paid; the minimum is covered from its exact amount", () => {
    expect(statementStatus(statement, eur("0"), eur("0"))).toEqual({
      state: "unpaid",
      minimumCovered: false,
    });
    expect(statementStatus(statement, eur("39.99"), eur("39.99"))).toEqual({
      state: "partly-paid",
      minimumCovered: false,
    });
    expect(statementStatus(statement, eur("40"), eur("40"))).toEqual({
      state: "partly-paid",
      minimumCovered: true,
    });
    expect(statementStatus(statement, eur("1840"), eur("1840"))).toEqual({
      state: "paid",
      minimumCovered: true,
    });
    expect(statementStatus(statement, eur("2000"), eur("2000"))).toEqual({
      state: "paid",
      minimumCovered: true,
    });
  });

  it("FIN-14@accounts AC8, FIN-14@accounts FR 3: refunds and cashback lower the statement but cover no minimum; «Сплачено» needs both", () => {
    expect(statementStatus(statement, eur("1840"), eur("0"))).toEqual({
      state: "partly-paid",
      minimumCovered: false,
    });
    expect(statementStatus(statement, eur("2000"), eur("39.99"))).toEqual({
      state: "partly-paid",
      minimumCovered: false,
    });
    expect(statementStatus(statement, eur("1840"), eur("40"))).toEqual({
      state: "paid",
      minimumCovered: true,
    });
    expect(statementStatus(statement, eur("100"), eur("40"))).toEqual({
      state: "partly-paid",
      minimumCovered: true,
    });
  });

  it("FIN-14@accounts FR 3: a statement of 0 is paid", () => {
    const zero = { ...statement, balance: eur("0"), minimumPayment: eur("0") };
    expect(statementStatus(zero, eur("0"), eur("0"))).toEqual({ state: "paid", minimumCovered: true });
  });

  it("FIN-14@accounts FR 3: dates and amounts typed by the user are checked", () => {
    const rules = { currency: "EUR", today: "2026-09-25", earliest: "1900-01-01" };
    const input = {
      statementDate: "2026-09-15",
      dueDate: "2026-10-10",
      balance: { amount: "1840.00", currency: "EUR" },
      minimumPayment: { amount: "40", currency: "EUR" },
    };
    expect("statement" in checkStatement(input, rules)).toBe(true);
    expect(checkStatement({ ...input, statementDate: "2026-02-30" }, rules)).toEqual({
      issues: [{ field: "statementDate", issue: "invalid" }],
    });
    expect(checkStatement({ ...input, statementDate: "1899-12-31" }, rules)).toEqual({
      issues: [{ field: "statementDate", issue: "invalid" }],
    });
  });
});
