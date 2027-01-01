import { describe, expect, it } from "vitest";
import { parseHistory } from "./parse-history.ts";

/** Security review of #2951: files where a row took the other side's currency without a mark. Every value is invented. */
const read = (header: string, rows: readonly string[], amountColumn?: number) =>
  parseHistory(
    new TextEncoder().encode(
      [`Date,Category,${header}`, ...rows.map((r, i) => `2026-10-0${i + 5},Food,${r}`)].join("\n") + "\n",
    ),
    {},
    amountColumn === undefined ? {} : { amountColumn },
  ).rows;

describe("BUD-21@PoC FR 28: a row never takes the other side's currency silently (#2549)", () => {
  it.each([
    ["Debit,Foreign currency,Foreign amount,Currency", ["-6.16,CAD,-8.34,USD", "-7.40,CAD,-10.00,USD"], 3],
    ["Waluta transakcji,Debit,Currency,Kwota transakcji", ["CAD,-6.16,USD,-8.34", "CAD,-7.40,USD,-10.00"]],
    ["Merchant currency,Debit,Currency,Merchant amount", ["CAD,-6.16,USD,-8.34", "CAD,-7.40,USD,-10.00"], 4],
  ] as const)("BUD-21@PoC FR 28: a place against the names proves nothing (%s)", (header, rows, column?) => {
    for (const r of read(header, rows, column)) {
      expect(["-6.16", "-7.40"]).toContain(r.amount);
      expect(r.currency).toBeNull();
      expect(r.flags).toContain("currency-missing");
    }
  });

  it.each([
    "Amount,Original amount,Currency",
    "Settlement amount,Original amount,Settlement currency",
    "Charged amount,Kwota transakcji,Charged currency",
  ])("BUD-21@PoC FR 28: the charge's only currency column is not the purchase's beside it (%s)", (header) => {
    for (const r of read(header, ["-6.16,-8.34,USD", "-7.40,-10.00,USD"], 4)) {
      expect(r.currency).toBeNull();
      expect(r.currencyUnknown).toBe(true);
    }
  });

  it("BUD-21@PoC FR 28: a purchase named with its currency is never lent the matched account's", () => {
    const header = "Purchase amount (CAD),Amount,First currency,Second currency";
    for (const r of read(header, ["-8.34,-6.16,CAD,USD", "-10.00,-7.40,CAD,USD"], 3)) {
      expect(r.currency).toBe("CAD");
      expect(r.currencyFromHeader).toBeUndefined();
    }
  });

  it("BUD-21@PoC FR 28: a sum that prints its currency keeps it beside a row the column stands for", () => {
    const rows = ["€8.34,-6.16,USD", "$9.00,-7.00,USD", "-5.00,-5.00,USD", "€4.00,-3.00,"];
    const got = read("Original amount,Amount,Currency", rows, 3);
    expect(got.map((r) => r.currency)).toEqual(["EUR", null, "USD", "EUR"]);
    expect(got.map((r) => r.currencyUnknown)).toEqual([undefined, true, undefined, undefined]);
    expect(got[0]!.flags).not.toContain("currency-missing");
    expect(got[3]!.flags).not.toContain("currency-missing");
    expect(got[1]!.flags).toContain("currency-missing");
  });

  it.each(["Auth code", "Merchant ID", "Points", "Items"])(
    "BUD-21@PoC FR 28: whole numbers of «%s» beside the currency are no second sum",
    (name) => {
      const got = read(`Transaction amount,Currency,${name}`, ["-8.34,USD,5411", "-7.40,USD,5812"]);
      expect(got.map((r) => [r.amount, r.currency])).toEqual([
        ["-8.34", "USD"],
        ["-7.40", "USD"],
      ]);
    },
  );
});

describe("BUD-21@PoC FR 28: each guard of the sides has a file that fails without it", () => {
  const CAD = ["CAD", "CAD"];
  const USD = ["USD", "USD"];
  const NONE = [null, null];
  it.each([
    ["Debit,Waluta,Foreign amount", ["-6.16,USD,", "-7.40,USD,-10.00"], 3, NONE],
    ["Price,Currency,Amount", ["-8.34,USD,-6.16", "-10.00,USD,-7.40"], 5, USD],
    ["Foreign amount (CAD),Currency,Amount", ["-8.34,USD,-6.16", "-10.00,USD,-7.40"], 5, USD],
    ["Card currency,Foreign amount,Amount", ["USD,-8.34,-6.16", "USD,-10.00,-7.40"], 4, NONE],
    [
      "Currency,Debit,Waluta,Price original,Code currency",
      ["USD,-6.16,CAD,-8.34,EUR", "USD,-7.40,CAD,-10.00,EUR"],
      4,
      NONE,
    ],
    [
      "Foreign amount,Code,Foreign currency,Amount,Code,Currency,Card currency",
      ["-8.34,ab,CAD,-6.16,ab,USD,EUR", "-10.00,cd,CAD,-7.40,cd,USD,EUR"],
      6,
      NONE,
    ],
    [
      "Total,Code,Foreign amount,Total currency,Code,Currency",
      ["-6.16,ab,-8.34,USD,ab,CAD", "-7.40,cd,-10.00,USD,cd,CAD"],
      3,
      USD,
    ],
    ["Foreign amount,Tax amount,Currency", ["-8.34,0.50,CAD", "-10.00,0.60,CAD"], 3, CAD],
    ["Foreign amount,Currency,VAT currency,Amount", ["-8.34,CAD,EUR,-6.16", "-10.00,CAD,EUR,-7.40"], 3, NONE],
    ["Foreign amount,Bank,Amount,Currency", ["-8.34,CAD,-6.16,USD", "-10.00,n/k,-7.40,USD"], 3, NONE],
    ["Original amount,Paid,Currency", ["-8.34,-6.16,USD", "-10.00,-7.40,USD"], 4, USD],
    [
      "Currency,Сумма операции,Валюта операции,Debit",
      ["USD,-8.34,CAD,-6.16", "USD,-10.00,CAD,-7.40"],
      6,
      NONE,
    ],
    [
      "Original amount,Original currency,Foreign amount,Currency",
      ["-8.34,CAD,-6.16,USD", "-10.00,CAD,-7.40,USD"],
      5,
      USD,
    ],
    ["Local,Local currency,Foreign amount", ["8,CAD,-8.34", "10,CAD,-9.00"], 5, NONE],
  ] as const)("BUD-21@PoC FR 28: %s", (header, rows, column, currencies) => {
    const got = read(header, rows, column);
    expect(got.map((r) => r.currency)).toEqual(currencies);
    for (const r of got) expect(r.flags.includes("currency-missing")).toBe(r.currency === null);
  });

  it("BUD-21@PoC FR 28: «Bank card currency» is not the purchase's: the charge stays the choice", () => {
    const header = "Foreign amount,Foreign currency,Amount,Currency,Bank card currency";
    const got = read(header, ["-8.34,CAD,-6.16,USD,EUR", "-10.00,CAD,-7.40,USD,EUR"]);
    expect(got.map((r) => [r.amount, r.currency])).toEqual([
      ["-6.16", "USD"],
      ["-7.40", "USD"],
    ]);
  });

  it("BUD-21@PoC FR 28: a purchase called «Local amount» is not lent the account's currency", () => {
    const header = "Card currency,Local amount,Local currency,Card amount";
    for (const r of read(header, ["USD,-8.34,CAD,-6.16", "USD,-10.00,CAD,-7.40"], 4)) {
      expect(r.currency).toBeNull();
      expect(r.currencyUnknown).toBe(true);
    }
  });
});
