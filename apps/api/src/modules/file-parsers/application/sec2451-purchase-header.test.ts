import { describe, expect, it } from "vitest";
import { parseHistory } from "./parse-history.ts";

/** Security review of #2451: a purchase's sum never takes another currency. Every name, sum and date is invented. */
const bytes = (lines: readonly string[]) => new TextEncoder().encode(lines.join("\n") + "\n");

describe("BUD-21@PoC FR 28: the purchase's sum and the answer about its currency (#2408)", () => {
  it.each([
    ["Date,Category,Original amount (CAD),Amount,Currency", ",USD"],
    ["Date,Category,Original amount (CAD),Amount (USD)", ""],
  ])(
    "BUD-21@PoC FR 28: «%s» — a matched account's currency does not replace the purchase's",
    (header, end) => {
      const p = parseHistory(
        bytes([header, `2026-10-05,Food,-8.34,-6.16${end}`, `2026-10-06,Food,-10.00,-7.30${end}`]),
        {},
        { amountColumn: 3 },
      );
      expect(p.rows.map((r) => [r.amount, r.currency, r.currencyFromHeader])).toEqual([
        ["-8.34", "CAD", undefined],
        ["-10.00", "CAD", undefined],
      ]);
    },
  );
});
