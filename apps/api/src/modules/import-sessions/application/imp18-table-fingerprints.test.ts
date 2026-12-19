import { describe, expect, it } from "vitest";
import type { StatementEvent } from "../../file-parsers/index.ts";
import { fingerprintRows } from "../../duplicate-matching/index.ts";
import { Money } from "@willowsum/domain-kernel";
import { fileRows, importedRowInput } from "./apply.ts";
import type { FilePlan, FileReview } from "./review.ts";

/**
 * IMP-18@main-flows FR 1, IMP-04@main-flows FR 5 (acceptance scenario 4 «Виписка банку після таблиці», #1761): a row of
 * the user's own table (the file card says «table»: an account column, the user's categories, the wide format) is
 * written with its fingerprint, so a bank statement imported after it pairs with it by the merge, not by the key of a
 * statement row. A statement's rows have none. Synthetic rows.
 */
const ACCOUNT = "0b8a2f8e-5c1d-4b7a-9a3e-1f2d3c4b5a69";
const event = (row: number, amount: string, over: Partial<StatementEvent> = {}): StatementEvent => ({
  row,
  date: "2025-03-04",
  valueDate: null,
  currency: "UAH",
  legs: [{ amount, currency: "UAH" }],
  fee: null,
  balance: null,
  original: null,
  rate: null,
  description: `Synthetic row ${row}`,
  counterparty: null,
  reference: null,
  currencyMark: null,
  flags: [],
  ...over,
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
const review = (kind: "table" | "statement" | null, accountId: string | null = ACCOUNT) =>
  ({
    accountId,
    accountCurrency: "UAH",
    checks: { currency: "UAH", ...(kind ? { card: { kind } } : {}) },
  }) as unknown as Pick<FileReview, "accountId" | "accountCurrency" | "checks">;

describe("IMP-18@main-flows FR 1: the rows of the user's table carry their fingerprints", () => {
  it("IMP-18@main-flows FR 1: a table's rows get the fingerprints of `fingerprintRows`, two identical rows told apart by the occurrence", () => {
    const events = [
      event(1, "-65.00", { description: "Кава", category: "Кафе" }),
      event(2, "-65.00", { description: "Кава", category: "Кафе" }),
      event(3, "-120.00", { description: "Таксі" }),
    ];
    const out = fileRows(events, plan, review("table"));
    const prints = out.rows.map((r) => r.sheetFingerprint);
    const expected = fingerprintRows([
      {
        accountId: ACCOUNT,
        date: "2025-03-04",
        amount: Money.of("-65.00", "UAH"),
        description: "Кава",
        category: "Кафе",
      },
      {
        accountId: ACCOUNT,
        date: "2025-03-04",
        amount: Money.of("-65.00", "UAH"),
        description: "Кава",
        category: "Кафе",
      },
      {
        accountId: ACCOUNT,
        date: "2025-03-04",
        amount: Money.of("-120.00", "UAH"),
        description: "Таксі",
        category: null,
      },
    ]);
    expect(prints).toEqual(expected);
    expect(new Set(prints).size).toBe(3);
    expect(prints[0]!.endsWith(":1")).toBe(true);
    expect(prints[1]!.endsWith(":2")).toBe(true);
    // The fingerprint goes on to the row module transactions writes (and a restore writes again).
    expect(importedRowInput("f", ACCOUNT, out.rows[0]!).sheetFingerprint).toBe(expected[0]);
  });

  it("IMP-18@main-flows FR 1: the fingerprint names the account the row is written to — the same row of two accounts differs", () => {
    const one = fileRows([event(1, "-65.00")], plan, review("table")).rows[0]!.sheetFingerprint;
    const other = fileRows(
      [event(1, "-65.00")],
      plan,
      review("table", "5d1c7e00-2b3a-4c5d-8e9f-0a1b2c3d4e5f"),
    ).rows[0]!.sheetFingerprint;
    expect(one).toBeTruthy();
    expect(other).toBeTruthy();
    expect(one).not.toBe(other);
  });

  it("IMP-18@main-flows FR 1: a bank statement's rows (and a file with no card or no account yet) have no fingerprint", () => {
    for (const r of [review("statement"), review(null), review("table", null)]) {
      const out = fileRows([event(1, "-65.00", { category: "Кафе" })], plan, r);
      expect(out.rows[0]!.sheetFingerprint).toBeUndefined();
      expect("sheetFingerprint" in importedRowInput("f", ACCOUNT, out.rows[0]!)).toBe(false);
    }
  });
});
