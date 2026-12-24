import { describe, expect, it } from "vitest";
import { parseHistory } from "./parse-history.ts";

/** Security review of #2451: a purchase's sum never takes another currency. Every name, sum and date is invented. */
const bytes = (lines: readonly string[]) => new TextEncoder().encode(lines.join("\n") + "\n");

describe("BUD-21@PoC FR 28: the purchase's sum and the answer about its currency (#2408)", () => {
  it("BUD-21@PoC FR 28: the purchase's currency named by the person keeps the purchase's sum", () => {
    const p = parseHistory(
      bytes([
        "Date,Category,Original amount,Original currency,Amount,Currency",
        "2026-10-05,Food,-8.34,CAD,-6.16,USD",
        "2026-10-06,Food,-10.00,CAD,-7.30,USD",
      ]),
      {},
      { columns: [{ column: 4, role: "currency" }] },
    );
    expect(p.rows.map((r) => [r.amount, r.currency])).toEqual([
      ["-8.34", "CAD"],
      ["-10.00", "CAD"],
    ]);
  });

  it("BUD-21@PoC FR 28: the sum and the currency column both named by the person are read as named", () => {
    const p = parseHistory(
      bytes([
        "Date,Category,Original amount,Original currency,Amount,Currency",
        "2026-10-05,Food,-8.34,CAD,-6.16,USD",
        "2026-10-06,Food,-10.00,CAD,-7.30,USD",
      ]),
      {},
      { amountColumn: 3, columns: [{ column: 6, role: "currency" }] },
    );
    expect(p.rows.map((r) => [r.amount, r.currency])).toEqual([
      ["-8.34", "USD"],
      ["-10.00", "USD"],
    ]);
  });
});
