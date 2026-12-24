import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-05@PoC AC 9: the chosen purchase's column where the currency columns are exchanged by their names, and the names
 * of the charge itself that hold words. Every name, amount and date is invented.
 */
const read = (header: string, row: string, columns?: { column: number; role: string }[]) =>
  parseStatement(
    new TextEncoder().encode(
      [
        `Date,Description,${header}`,
        ...Array.from({ length: 20 }, (_, i) => `2026-10-${String(i + 1).padStart(2, "0")},Shop,${row}`),
      ].join("\n") + "\n",
    ),
    {},
    columns ? { rules: { columns } } : {},
  ).events.events.map((e) => [e.legs[0]?.amount ?? null, e.currency]);

describe("IMP-05@PoC AC 9: the purchase's column chosen beside a bare «Currency»", () => {
  for (const [header, row, sum] of [
    ["Original amount,Currency,Amount,Account currency", "-8.34,CAD,-6.16,USD", 3],
    ["Amount,Account currency,Original amount,Currency", "-6.16,USD,-8.34,CAD", 5],
  ] as const)
    it(`IMP-05@PoC AC 9: «${header}» keeps the purchase's currency`, () => {
      expect(read(header, row, [{ column: sum, role: "amount" }])).toEqual(Array(20).fill(["-8.34", "CAD"]));
    });
});

describe("IMP-05@PoC AC 9: the purchase's currency column named as such beside the chosen purchase", () => {
  it("IMP-05@PoC AC 9: the sum keeps it, not the account's", () => {
    const columns = [
      { column: 3, role: "amount" },
      { column: 4, role: "original-currency" },
    ];
    expect(
      read("Original amount,Operation currency,Amount,Account currency", "-8.34,CAD,-6.16,USD", columns),
    ).toEqual(Array(20).fill(["-8.34", "CAD"]));
  });
});

describe("IMP-05@PoC AC 9: the purchase's currency column taken away beside the chosen purchase", () => {
  for (const header of [
    "Original amount,Operation currency,Amount,Account currency",
    "Original amount,Currency,Amount,Account currency",
    "Original amount,Original currency,Amount,Currency",
  ])
    it(`IMP-05@PoC AC 9: «${header}»: the currency is asked, not the charge's lent`, () => {
      const columns = [
        { column: 3, role: "amount" },
        { column: 4, role: "ignore" },
      ];
      expect(read(header, "-8.34,CAD,-6.16,USD", columns)).toEqual(Array(20).fill(["-8.34", null]));
    });
});

describe("IMP-05@PoC AC 9: a name of the charge itself keeps the pair beside words", () => {
  for (const name of ["Amount", "Billing amount", "Amount (USD)", "Sum", "Kwota w walucie karty"])
    it(`IMP-05@PoC AC 9: «${name}» with words in every row is not replaced by the purchase`, () => {
      expect(read(`Original amount,Original currency,${name},Currency`, "-8.34,CAD,pending,USD")).toEqual(
        Array(20).fill([null, "USD"]),
      );
    });
});
