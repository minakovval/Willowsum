import { describe, expect, it } from "vitest";
import { isolatedStatementParser } from "../../file-parsers/index.ts";
import { fileRows } from "./apply.ts";
import type { FilePlan, FileReview } from "./review.ts";

/**
 * IMP-02@PoC FR 10 (#2336): a row whose currency contradicts the one the amount column's header names is not written —
 * never in the account's currency — until the columns or the currency are changed. Invented data.
 */
const FILE = [
  "Date,Description,Balance,Currency,Amount (USD)",
  "2026-10-05,Shop A,-8.34,CAD,-6.16",
  "2026-10-06,Shop B,-80.01,MXN,-4.41",
  "2026-10-07,Shop C,-9.35,CAD,-6.91",
  "2026-10-08,Shop D,-15.60,USD,-15.60",
].join("\n");

const plan: FilePlan = {
  fileId: "f",
  balance: null,
  excluded: [],
  flipped: [],
  forced: [],
  readings: [],
  dateOrder: null,
};

const written = async (accountCurrency: string | null, fixedCurrency?: string) => {
  const parsed = await isolatedStatementParser().parse(
    new TextEncoder().encode(FILE),
    {},
    {
      today: "2026-12-22",
      ...(accountCurrency ? { account: { currencies: [accountCurrency], multiCurrency: false } } : {}),
      ...(fixedCurrency ? { fixedCurrency } : {}),
    },
  );
  const review = { accountCurrency, checks: parsed.checks } as unknown as FileReview;
  const out = fileRows(parsed.events.events, plan, review);
  return {
    rows: out.rows.map((r) => [r.row, r.amount.amount.toFixed(2), r.amount.currency]),
    issues: out.issues.map((i) => [i.row, i.issue]),
    flags: parsed.events.events.map((e) => e.flags.includes("currency-ambiguous")),
  };
};

describe("IMP-02@PoC FR 10: the write path of a contradicted currency", () => {
  it.each([["CAD"], [null]])(
    "IMP-02@PoC FR 10: account %s — the contradicted rows are refused, the USD row is written",
    async (account) => {
      const out = await written(account);
      expect(out.issues).toEqual([
        [2, "currency"],
        [3, "currency"],
        [4, "currency"],
      ]);
      expect(out.rows).toEqual([[5, "-15.60", "USD"]]);
    },
  );

  it("IMP-02@PoC FR 10: a fixed currency lifts the mark and the rows are written", async () => {
    const out = await written("CAD", "CAD");
    expect(out.flags).toEqual([false, false, false, false]);
    expect(out.issues).toEqual([]);
    expect(out.rows).toEqual([
      [2, "-6.16", "CAD"],
      [3, "-4.41", "CAD"],
      [4, "-6.91", "CAD"],
      [5, "-15.60", "CAD"],
    ]);
  });
});
