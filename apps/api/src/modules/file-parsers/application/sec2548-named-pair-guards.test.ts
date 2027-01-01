import { describe, expect, it } from "vitest";
import { parseHistory } from "./parse-history.ts";

/** Security review of #2548: each guard of the named pair has a file that fails without it. Every value is invented. */
const read = (header: string, rows: readonly string[], amountColumn?: number) =>
  parseHistory(
    new TextEncoder().encode(
      [`Date,Category,${header}`, ...rows.map((r, i) => `2026-10-0${i + 5},Food,${r}`)].join("\n") + "\n",
    ),
    {},
    amountColumn === undefined ? {} : { amountColumn },
  ).rows.map((r) => [r.amount, r.currency]);

describe("BUD-21@PoC FR 28: the guards of the named pair (#2458)", () => {
  it.each([
    ["Exchange rate amount", "0.74"],
    ["Exchange rate currency", "EUR"],
  ])("BUD-21@PoC FR 28: «%s» is no side of the pair", (name, cell) => {
    const rows = [`-8.34,CAD,-6.16,USD,${cell}`, `-10.00,CAD,-7.40,USD,${cell}`];
    const header = `Foreign amount,Foreign currency,Amount,Currency,${name}`;
    expect(read(header, rows)).toEqual([
      ["-6.16", "USD"],
      ["-7.40", "USD"],
    ]);
    expect(read(header, rows, 3)).toEqual([
      ["-8.34", "CAD"],
      ["-10.00", "CAD"],
    ]);
  });

  it("BUD-21@PoC FR 28: a sum «in foreign currency» is no currency column", () => {
    const header = "Amount in foreign currency,Foreign currency,Amount in account currency,Currency";
    expect(read(header, ["-8.34,CAD,-6.16,USD", "-10.00,CAD,-7.40,USD"])).toEqual([
      ["-8.34", "CAD"],
      ["-10.00", "CAD"],
    ]);
  });

  it("BUD-21@PoC FR 28: two sums of the account are no pair of sides", () => {
    const rows = ["-8.34,CAD,-6.16,USD", "-10.00,CAD,-7.40,USD"];
    expect(read("Amount,Foreign currency,Card amount,Currency", rows, 5)).toEqual([
      ["-6.16", "USD"],
      ["-7.40", "USD"],
    ]);
  });

  it("BUD-21@PoC FR 28: a charge named with «Rs» is the account's sum", () => {
    const rows = ["-8.34,CAD,-516.00,INR", "-10.00,CAD,-618.00,INR"];
    expect(read("Foreign amount,Foreign currency,Amount Rs,Currency", rows)).toEqual([
      ["-516.00", "INR"],
      ["-618.00", "INR"],
    ]);
  });

  it("BUD-21@PoC AC53: a gap in the charge beside a full charge currency keeps the charge", () => {
    const rows = ["-8.34,CAD,-6.16,USD", "-10.00,CAD,,USD", "-12.00,CAD,-8.90,USD"];
    expect(read("Foreign amount,Foreign currency,Amount,Currency", rows)).toEqual([
      ["-6.16", "USD"],
      [null, "USD"],
      ["-8.90", "USD"],
    ]);
  });
});
