import { describe, expect, it } from "vitest";
import { parseHistory } from "./parse-history.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-05@PoC AC 9, BUD-21@PoC FR 28: beside a purchase only a column with an amount's word is a charge of words; a text
 * under «Payment», «Paid» or «Total» stays a text. Every name, amount and date is invented.
 */
const TEXTS = ["Coffee", "Books", "Rent", "Taxi"];
const file = (header: string, row: (text: string) => string) =>
  new TextEncoder().encode(
    [
      header,
      ...Array.from(
        { length: 20 },
        (_, i) => `2026-10-${String(i + 1).padStart(2, "0")},${row(TEXTS[i % 4]!)}`,
      ),
    ].join("\n") + "\n",
  );

describe("a text column named as a payment beside a purchase", () => {
  for (const name of ["Payment", "Paid", "Total"]) {
    it(`IMP-05@PoC AC 9, BUD-21@PoC FR 28: «${name}» keeps the row's description`, () => {
      const bytes = file(
        `Date,${name},Original amount,Original currency,Amount,Currency`,
        (t) => `${t},-8.34,CAD,-6.16,USD`,
      );
      const events = parseStatement(bytes).events.events;
      expect(events.map((e) => e.description)).toEqual(events.map((_, i) => TEXTS[i % 4]));
      expect(events.every((e) => e.legs[0]?.amount === "-6.16" && e.currency === "USD")).toBe(true);
      const rows = parseHistory(bytes).rows;
      expect(rows.map((r) => r.description)).toEqual(rows.map((_, i) => TEXTS[i % 4]));
    });

    it(`BUD-21@PoC FR 28: «${name}» does not take the currency from a history's only sum`, () => {
      const bytes = file(`Date,${name},Original amount,Currency`, (t) => `${t},-8.34,CAD`);
      for (const r of parseHistory(bytes).rows) expect([r.amount, r.currency]).toEqual(["-8.34", "CAD"]);
    });
  }
});
