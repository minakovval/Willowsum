import { describe, expect, it } from "vitest";
import { parseHistory } from "./parse-history.ts";

/**
 * BUD-21@PoC FR 28 (#2477): the share of empty charge cells does not change which side of a «purchase + charge» pair
 * a history row takes. Every name, amount and date is invented.
 */
const ROWS = 20;
const file = (header: string, row: (empty: boolean) => string, empties: number) =>
  new TextEncoder().encode(
    [
      `Date,Category,Account,${header}`,
      ...Array.from(
        { length: ROWS },
        (_, i) => `2026-10-${String(i + 1).padStart(2, "0")},Food,Card,${row(i < empties)}`,
      ),
    ].join("\n") + "\n",
  );
const sums = (header: string, row: (empty: boolean) => string, empties: number) =>
  parseHistory(file(header, row, empties)).rows.map((r) => [r.amount, r.currency]);
const expected = (empties: number, read: [string | null, string | null], blank: [null, string | null]) =>
  Array.from({ length: ROWS }, (_, i) => (i < empties ? blank : read));

const LAYOUTS = [
  {
    name: "purchase first",
    header: "Original amount,Original currency,Amount,Currency",
    row: (e: boolean) => `-8.34,CAD,${e ? "" : "-6.16"},USD`,
    currencyOfBlank: "USD",
  },
  {
    name: "charge first",
    header: "Amount,Currency,Original amount,Original currency",
    row: (e: boolean) => `${e ? "" : "-6.16"},USD,-8.34,CAD`,
    currencyOfBlank: "USD",
  },
  {
    name: "currency before the sum",
    header: "Original currency,Original amount,Currency,Amount",
    row: (e: boolean) => `CAD,-8.34,USD,${e ? "" : "-6.16"}`,
    currencyOfBlank: "USD",
  },
  {
    name: "the charge's currency empty beside its empty sum",
    header: "Original amount,Original currency,Amount,Currency",
    row: (e: boolean) => `-8.34,CAD,${e ? "," : "-6.16,USD"}`,
    currencyOfBlank: "USD",
  },
  {
    name: "a code in the charge's name",
    header: 'Original amount,Original currency,"Amount (USD)",Currency',
    row: (e: boolean) => `-8.34,CAD,${e ? "" : "-6.16"},USD`,
    currencyOfBlank: "USD",
  },
  {
    name: "codes in both names and no currency column of the purchase",
    header: "Original amount (CAD),Amount (USD),Currency",
    row: (e: boolean) => `-8.34,${e ? "" : "-6.16"},USD`,
    currencyOfBlank: "USD",
  },
  {
    name: "no currency column of the purchase",
    header: "Original amount,Amount,Currency",
    row: (e: boolean) => `-8.34,${e ? "" : "-6.16"},USD`,
    currencyOfBlank: "USD",
  },
] as const;

describe("BUD-21@PoC FR 28: empty charge cells do not change the side of a row's sum (#2477)", () => {
  for (const layout of LAYOUTS)
    it.each([1, 3, 5, 10, 15, 19])(`BUD-21@PoC AC55: ${layout.name}, %i empty of 20`, (n) => {
      expect(sums(layout.header, layout.row, n)).toEqual(
        expected(n, ["-6.16", "USD"], [null, layout.currencyOfBlank]),
      );
    });

  it.each([5, 10])("BUD-21@PoC AC55: a row with an empty charge is marked unread, %i empty of 20", (n) => {
    const p = parseHistory(file(LAYOUTS[0].header, LAYOUTS[0].row, n));
    expect(p.rows.filter((r) => r.flags.includes("amount-unreadable"))).toHaveLength(n);
    expect(p.amountColumn!.variants.map((v) => v.column)).toEqual([6, 4]);
  });

  it("BUD-21@PoC AC55: the person's choice of the purchase takes the purchase's side", () => {
    const p = parseHistory(file(LAYOUTS[0].header, LAYOUTS[0].row, 10), {}, { amountColumn: 4 });
    for (const r of p.rows) expect([r.amount, r.currency]).toEqual(["-8.34", "CAD"]);
  });
});
