import { describe, expect, it } from "vitest";
import { parseHistory } from "./parse-history.ts";

/** Confirmation of #2490: two currency columns, the purchase's told by its name. Every name, sum and date is invented. */
const ROWS = 20;
const parse = (header: string, row: (charge: string) => string, empties: number, corrections = {}) =>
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
    corrections,
  ).rows;
const money = (rows: ReturnType<typeof parse>) => rows.map((r) => [r.amount, r.currency]);
const all = (sum: string, currency: string) => Array.from({ length: ROWS }, () => [sum, currency]);

const PAIRS = ["Operation currency", "Foreign currency", "Purchase currency", "Валюта покупки"].flatMap((p) =>
  ["Account currency", "Card currency", "Billing currency", "Валюта картки"].map((c) => [p, c] as const),
);

describe("BUD-21@PoC FR 28: each sum keeps the currency its column's name gives it (#2490)", () => {
  it.each(PAIRS)("BUD-21@PoC AC55: «%s» beside «%s»: the charge is in its own currency", (p, c) => {
    for (const empties of [0, 1, 5, 19]) {
      const rows = parse(`Original amount,${p},Amount,${c}`, (sum) => `-8.34,CAD,${sum},USD`, empties);
      expect(money(rows.slice(empties))).toEqual(all("-6.16", "USD").slice(empties));
      expect(rows.map((r) => r.amount === null && r.flags.includes("amount-unreadable"))).toEqual(
        Array.from({ length: ROWS }, (_, i) => i < empties),
      );
    }
  });

  it.each(PAIRS)("BUD-21@PoC FR 28: «%s» beside «%s»: the chosen purchase is in its own currency", (p, c) => {
    const header = `Original amount,${p},Amount,${c}`;
    const row = (sum: string) => `-8.34,CAD,${sum},USD`;
    for (const empties of [0, 5]) {
      expect(money(parse(header, row, empties, { amountColumn: 3 }))).toEqual(all("-8.34", "CAD"));
      expect(money(parse(header, row, empties, { columns: [{ column: 4, role: "currency" }] }))).toEqual(
        all("-8.34", "CAD"),
      );
    }
  });

  it("BUD-21@PoC FR 28: both columns named as the purchase's: the one beside the charge stays its currency", () => {
    const header = "Original amount,Original currency,Amount,Operation currency";
    expect(money(parse(header, (sum) => `-8.34,CAD,${sum},USD`, 0))).toEqual(all("-6.16", "USD"));
  });
});
