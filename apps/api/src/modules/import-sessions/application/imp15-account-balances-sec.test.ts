import { describe, expect, it } from "vitest";
import type { StatementEvent } from "../../file-parsers/index.ts";
import { accountBalanceOf } from "./account-balances.ts";

const ev = (row: number, amount: string, balance: string): StatementEvent =>
  ({
    row,
    date: "2026-03-15",
    valueDate: null,
    currency: "UAH",
    legs: [{ amount, currency: "UAH" }],
    fee: null,
    balance,
    original: null,
    rate: null,
    description: `Рядок ${row}`,
    counterparty: null,
    reference: null,
    currencyMark: null,
    flags: [],
    account: "a0",
  }) as StatementEvent;

describe("IMP-17@import FR 4: a break of more than 1 kopiyka is a mismatch", () => {
  it("IMP-17@import FR 4: a printed balance 0.02 off the chain is reported, with the difference and the row", () => {
    const out = accountBalanceOf("a0", [ev(1, "-30.00", "70.00"), ev(2, "-10.00", "60.02")]);
    expect(out).toMatchObject({ key: "a0", status: "mismatch", difference: "0.02", row: 2, breaks: 1 });
  });

  it("IMP-17@import FR 4: 0.01 off is within the minimal unit", () => {
    const out = accountBalanceOf("a0", [ev(1, "-30.00", "70.00"), ev(2, "-10.00", "60.01")]);
    expect(out).toMatchObject({ key: "a0", status: "verified", breaks: 0 });
  });
});
