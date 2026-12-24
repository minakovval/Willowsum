import { describe, expect, it } from "vitest";
import { parseHistory } from "./parse-history.ts";
import { parseStatement } from "./parse-statement.ts";

/** IMP-05@PoC AC 9, BUD-21@PoC FR 28: whose currency the charge gets beside a purchase. Every value is invented. */
const file = (header: string, row: (charge: string) => string, n: number, cell: string) =>
  new TextEncoder().encode(
    [
      `Date,Description,${header}`,
      ...Array.from(
        { length: 20 },
        (_, i) => `2026-10-${String(i + 1).padStart(2, "0")},Shop,${row(i < n ? cell : "-6.16")}`,
      ),
    ].join("\n") + "\n",
  );
const statement = (bytes: Uint8Array) =>
  parseStatement(bytes).events.events.map((e) => [
    e.legs[0]?.amount ?? null,
    e.currency,
    e.original?.amount,
    e.original?.currency,
  ]);
const CASES = [
  ["", 0],
  ["", 5],
  ["", 19],
  ["", 20],
  ["pending", 5],
  ["pending", 20],
] as const;

describe("IMP-05@PoC AC 9: the account's currency column beside a bare «Currency»", () => {
  for (const account of ["Account currency", "Валюта рахунку"])
    for (const [cell, n] of CASES)
      it(`IMP-05@PoC AC 9: «${account}», ${n} of 20 charged cells «${cell}»: the charge is in it`, () => {
        for (const [header, row] of [
          [`Original amount,Currency,Amount,${account}`, (c: string) => `-8.34,CAD,${c},USD`],
          [`Amount,${account},Original amount,Currency`, (c: string) => `${c},USD,-8.34,CAD`],
        ] as const)
          expect(statement(file(header, row, n, cell))).toEqual([
            ...Array(n).fill([null, "USD", "-8.34", "CAD"]),
            ...Array(20 - n).fill(["-6.16", "USD", "-8.34", "CAD"]),
          ]);
      });

  it("IMP-05@PoC AC 9: two columns named as the account's are not exchanged", () => {
    const got = ["Account currency,Card currency", "Card currency,Account currency"].map(
      (pair) => statement(file(`Original amount,Amount,${pair}`, (c) => `-8.34,${c},USD,EUR`, 0, ""))[0]![1],
    );
    expect(got).toEqual(["USD", "USD"]);
  });

  it("BUD-21@PoC FR 28: a history row's charge is in the account's currency too", () => {
    const bytes = file(
      "Original amount,Currency,Amount,Account currency",
      (c) => `-8.34,CAD,${c},USD`,
      5,
      "pending",
    );
    expect(parseHistory(bytes).rows.map((r) => [r.amount, r.currency])).toEqual([
      ...Array(5).fill([null, "USD"]),
      ...Array(15).fill(["-6.16", "USD"]),
    ]);
  });
});

describe("IMP-05@PoC AC 9: a converted column's currency is not the charge's", () => {
  for (const currency of ["Operation currency", "Original currency"])
    for (const n of [0, 5, 20])
      it(`IMP-05@PoC AC 9: «${currency}» beside «SUM in EUR», ${n} of 20 empty: the currency is asked`, () => {
        const bytes = file(
          `Original amount,${currency},Amount,SUM in EUR`,
          (c) => `-8.34,CAD,${c},-5.55`,
          n,
          "",
        );
        expect(statement(bytes)).toEqual([
          ...Array(n).fill([null, null, "-8.34", "CAD"]),
          ...Array(20 - n).fill(["-6.16", null, "-8.34", "CAD"]),
        ]);
        for (const e of parseStatement(bytes).events.events) expect(e.flags).toContain("currency-missing");
      });

  it("IMP-05@PoC AC 9: a named balance still says the account's currency", () => {
    const bytes = file(
      "Original amount,Original currency,Amount,Balance (USD)",
      (c) => `-8.34,CAD,${c},90.10`,
      5,
      "",
    );
    expect(statement(bytes)[19]).toEqual(["-6.16", "USD", "-8.34", "CAD"]);
  });
});

describe("IMP-05@PoC AC 9, BUD-21@PoC FR 28: the limits of the charge printed as words", () => {
  it("IMP-05@PoC AC 9: cells with digits («hold 5») are no words: every row is marked, none is the purchase", () => {
    const row = (c: string) => `-8.34,CAD,${c},USD`;
    const bytes = file("Original amount,Original currency,Amount,Currency", row, 5, "hold 5");
    expect(statement(bytes)).toEqual(Array(20).fill([null, "USD", "-8.34", "CAD"]));
    for (const e of parseStatement(bytes).events.events) expect(e.flags).toContain("amount-unreadable");
  });

  it("IMP-05@PoC AC 9: without a purchase the column of words does not replace the sum that reads", () => {
    const bytes = file("Amount,Currency,Total", (c) => `${c},USD,-7.77`, 10, "pending");
    expect(parseStatement(bytes).events.events.map((e) => e.legs[0]?.amount)).toEqual(
      Array(20).fill("-7.77"),
    );
  });

  it("BUD-21@PoC FR 28: without a purchase a column mostly of words is no variant of the amount", () => {
    const bytes = file("Amount,Currency,Total", (c) => `${c},USD,-7.77`, 12, "pending");
    expect(parseHistory(bytes).amountColumn?.variants.map((v) => v.header)).toEqual(["Total"]);
  });
});
