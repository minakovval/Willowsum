import { describe, expect, it } from "vitest";
import { parseHistory } from "./parse-history.ts";

/** Security review of #2490: the limits of the «purchase + charge» guard. Every name, sum and date is invented. */
const ROWS = 20;
const parse = (header: string, row: (empty: boolean) => string, empties: number) =>
  parseHistory(
    new TextEncoder().encode(
      [
        `Date,Category,${header}`,
        ...Array.from(
          { length: ROWS },
          (_, i) => `2026-10-${String(i + 1).padStart(2, "0")},Food,${row(i < empties)}`,
        ),
      ].join("\n") + "\n",
    ),
  );
const money = (p: ReturnType<typeof parse>) => p.rows.map((r) => [r.amount, r.currency]);

describe("BUD-21@PoC FR 28: the limits of the pair's guard (#2490)", () => {
  it.each(["Amount USD", "USD Amount", "Amount (USD)"])(
    "BUD-21@PoC AC55: «%s» — every empty charge is marked, none takes the purchase",
    (name) => {
      const p = parse(`Original amount (CAD),${name},Currency`, (e) => `-8.34,${e ? "" : "-6.16"},USD`, 10);
      expect(money(p)).toEqual(
        Array.from({ length: ROWS }, (_, i) => (i < 10 ? [null, "USD"] : ["-6.16", "USD"])),
      );
      expect(p.rows.map((r) => r.flags.includes("amount-unreadable"))).toEqual(
        Array.from({ length: ROWS }, (_, i) => i < 10),
      );
    },
  );

  it("BUD-21@PoC FR 28: two sums with no purchase among them: the fuller one is the amount", () => {
    const p = parse("Amount,Billing amount,Currency", (e) => `${e ? "" : "-6.16"},-8.34,USD`, 10);
    expect(money(p)).toEqual(Array.from({ length: ROWS }, () => ["-8.34", "USD"]));
  });

  it("BUD-21@PoC FR 28: a sum of another name beside the purchase is no charge", () => {
    const p = parse("Original amount,Amount refunded,Currency", (e) => `-8.34,${e ? "" : "-6.16"},USD`, 10);
    expect(money(p)).toEqual(Array.from({ length: ROWS }, () => ["-8.34", "USD"]));
  });
});
