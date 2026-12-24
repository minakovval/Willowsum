import { describe, expect, it } from "vitest";
import { parseHistory } from "./parse-history.ts";

/** Security review of #2490: the charge never takes the purchase's currency. Every name, sum and date is invented. */
const ROWS = 20;
const parse = (header: string, row: (charge: string) => string, empties: number, amountColumn?: number) =>
  parseHistory(
    new TextEncoder().encode(
      [
        `Date,Category,${header}`,
        ...Array.from(
          { length: ROWS },
          (_, i) => `2026-10-${String(i + 1).padStart(2, "0")},Food,${row(i < empties ? "" : "-6.16")}`,
        ),
      ].join("\n") + "\n",
    ),
    {},
    amountColumn === undefined ? {} : { amountColumn },
  ).rows.map((r) => [r.amount, r.currency]);
const all = (sum: string, currency: string | null) => Array.from({ length: ROWS }, () => [sum, currency]);

describe("BUD-21@PoC FR 28: the only currency column is named as the purchase's (#2490)", () => {
  const NAMES = [
    "Operation currency",
    "Foreign currency",
    "Purchase currency",
    "Валюта покупки",
    "Waluta operacji",
  ];

  it.each(NAMES)("BUD-21@PoC AC53: «%s» is no currency of the charge", (name) => {
    expect(parse(`Original amount,${name},Amount`, (c) => `-8.34,CAD,${c}`, 0)).toEqual(all("-6.16", null));
    expect(parse(`Amount,Original amount,${name}`, (c) => `${c},-8.34,CAD`, 0)).toEqual(all("-6.16", null));
  });

  it.each(NAMES)(
    "BUD-21@PoC FR 28: «%s» — a charge with gaps leaves the purchase in its currency",
    (name) => {
      for (const empties of [1, 5, 10, 19])
        expect(parse(`Original amount,${name},Amount`, (c) => `-8.34,CAD,${c}`, empties)).toEqual(
          all("-8.34", "CAD"),
        );
    },
  );

  it.each(NAMES)("BUD-21@PoC FR 28: «%s» stays the chosen purchase's currency", (name) => {
    for (const empties of [0, 5])
      expect(parse(`Original amount,${name},Amount`, (c) => `-8.34,CAD,${c}`, empties, 3)).toEqual(
        all("-8.34", "CAD"),
      );
  });

  it("BUD-21@PoC AC53: a code in the charge's name is its currency beside the purchase's column", () => {
    const row = (c: string) => `-8.34,CAD,${c}`;
    expect(parse("Original amount,Operation currency,Amount (USD)", row, 0)).toEqual(all("-6.16", "USD"));
  });

  it("BUD-21@PoC AC55: a charge empty in every row lends the purchase no currency", () => {
    const header = "Original amount,Original currency,Amount,Currency";
    expect(parse(header, (c) => `-8.34,CAD,${c},USD`, ROWS)).toEqual(all("-8.34", "CAD"));
  });
});
