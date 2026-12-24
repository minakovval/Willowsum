import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-05@PoC AC 9: a recipe that names only the sum, the purchase's column, reads it in the purchase's currency, never
 * in the charge's. Every name, amount and date is invented.
 */
type Rule = { column: number; role: string };
const read = (header: string, row: string, columns: Rule[]) =>
  parseStatement(
    new TextEncoder().encode(
      [
        `Date,Description,${header}`,
        ...Array.from({ length: 20 }, (_, i) => `2026-10-${String(i + 1).padStart(2, "0")},Shop,${row}`),
      ].join("\n") + "\n",
    ),
    {},
    { rules: { columns } },
  ).events.events.map((e) => [e.legs[0]?.amount, e.currency]);

describe("the purchase's column chosen as the sum", () => {
  for (const [header, row, sum] of [
    ["Original amount,Operation currency,Amount,Account currency", "-8.34,CAD,-6.16,USD", 3],
    ["Amount,Account currency,Original amount,Operation currency", "-6.16,USD,-8.34,CAD", 5],
    ["Original amount,Original currency,Amount,Currency", "-8.34,CAD,-6.16,USD", 3],
    ["Original amount,Amount,Operation currency", "-8.34,-6.16,CAD", 3],
  ] as const)
    it(`IMP-05@PoC AC 9: «${header}» keeps the purchase's currency`, () => {
      expect(read(header, row, [{ column: sum, role: "amount" }])).toEqual(Array(20).fill(["-8.34", "CAD"]));
    });

  it("IMP-05@PoC AC 9: a currency column the person named stays", () => {
    const columns = [
      { column: 3, role: "amount" },
      { column: 6, role: "currency" },
    ];
    expect(
      read("Original amount,Operation currency,Amount,Account currency", "-8.34,CAD,-6.16,USD", columns),
    ).toEqual(Array(20).fill(["-8.34", "USD"]));
  });
});
