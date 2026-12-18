import { describe, expect, it } from "vitest";
import type { StatementEvent } from "../../file-parsers/index.ts";
import { fileRows } from "./apply.ts";
import type { FilePlan, FileReview } from "./review.ts";

/**
 * ACC-06@accounts AC6, owner decision 2026-12-04 («1а»): an import row in HRK is written only with a date before
 * 2023-01-01; a row dated 2023-01-01 or later is refused with the issue `currency`. Synthetic rows.
 */
const event = (row: number, date: string): StatementEvent => ({
  row,
  date,
  valueDate: null,
  currency: "HRK",
  legs: [{ amount: "-12.30", currency: "HRK" }],
  fee: null,
  balance: null,
  original: null,
  rate: null,
  description: `Синтетичний рядок ${row}`,
  counterparty: null,
  reference: null,
  currencyMark: null,
  flags: [],
});
const plan: FilePlan = {
  fileId: "f",
  balance: null,
  excluded: [],
  flipped: [],
  forced: [],
  readings: [],
  dateOrder: null,
};
const review = { accountCurrency: "HRK", checks: { currency: "HRK" } } as unknown as Pick<
  FileReview,
  "accountCurrency" | "checks"
>;

describe("ACC-06@accounts AC6 (owner decision 2026-12-04, «1а»): HRK import rows only for dates before 2023-01-01", () => {
  it("ACC-06@accounts AC6: an HRK row dated 2022-12-31 is written; rows dated 2023-01-01 and later are refused as `currency`", () => {
    const out = fileRows(
      [event(1, "2022-12-31"), event(2, "2023-01-01"), event(3, "2026-11-16")],
      plan,
      review,
    );
    expect(out.rows.map((r) => [r.row, r.amount.toDecimalString()])).toEqual([[1, "-12.3"]]);
    expect(out.issues).toEqual([
      { row: 2, issue: "currency" },
      { row: 3, issue: "currency" },
    ]);
  });
});
