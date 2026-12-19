import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import type { IncomingRow, KnownTransaction, SheetRow } from "../domain/index.ts";
import { compareTableRows, fingerprintRows, planImport, type SheetCandidate } from "./index.ts";

/**
 * IMP-04@main-flows FR 3, AC4, AC8; IMP-18@main-flows FR 1 (acceptance scenario 5 of `main-flows`, #1761 part 2): the
 * updated version of a table imported before. `compareTableRows` gives the groups «Без змін» / «Змінені» / «Нові» /
 * «Зниклі з таблиці» of a file's rows by their fingerprints; the apply's plan (`planImport`) writes only the new rows —
 * an unchanged row and a changed one stand for the transaction they were imported as, so no duplicate is written.
 * Synthetic data.
 */
const ACCOUNT = "acc";
const UAH = (a: string) => Money.of(a, "UAH");
const sheet = (date: string, amount: string, description: string): SheetRow => ({
  accountId: ACCOUNT,
  date,
  amount: UAH(amount),
  description,
  category: null,
});

const first: SheetRow[] = [
  sheet("2025-03-04", "3342.29", "Synthetic Employer payroll"),
  sheet("2025-03-04", "-717.03", "Synthetic Utilities"),
  sheet("2025-03-05", "-1383.62", "Synthetic Market"),
  sheet("2025-03-08", "-247.95", "Synthetic Cinema"),
];
const firstPrints = fingerprintRows(first);
const known = (i: number, over: Partial<SheetCandidate> = {}): SheetCandidate => ({
  transactionId: `t${i + 1}`,
  accountId: ACCOUNT,
  amount: first[i]!.amount,
  date: first[i]!.date,
  description: first[i]!.description,
  balanceAfter: null,
  status: "posted",
  source: "imported",
  importBatchId: "batch-first",
  hidden: false,
  transfer: false,
  matched: false,
  sheetFingerprint: firstPrints[i]!,
  statementSource: false,
  manualFields: [],
  ...over,
});
const existing = first.map((_, i) => known(i));

// The updated table: row 1's amount changed, rows 2 and 3 gone, row 4 as it was, two new rows.
const updated: SheetRow[] = [
  sheet("2025-03-04", "1.11", "Synthetic Employer payroll"),
  sheet("2025-03-08", "-247.95", "Synthetic Cinema"),
  sheet("2025-03-10", "-10.00", "Synthetic New A"),
  sheet("2025-03-11", "-20.00", "Synthetic New B"),
];
const updatedPrints = fingerprintRows(updated);
const asRows = (rows: readonly SheetRow[], prints: readonly string[]) =>
  rows.map((r, i) => ({ row: i + 1, date: r.date, sheetFingerprint: prints[i]! }));
const incoming = (rows: readonly SheetRow[], prints: readonly string[]): IncomingRow[] =>
  rows.map((r, i) => ({
    row: i + 1,
    amount: r.amount,
    date: r.date,
    description: r.description,
    balance: null,
    status: "posted",
    sheetFingerprint: prints[i]!,
  }));
const deps = (rows: readonly SheetCandidate[]) => ({
  importCandidates: { page: async () => rows },
  candidates: { page: async (): Promise<readonly KnownTransaction[]> => rows },
});

describe("IMP-04@main-flows scenario 5: the updated table against its earlier import", () => {
  it("IMP-04@main-flows FR 3: the rows are «Без змін», «Змінені» (one field), «Нові», and the gone ones «Зниклі з таблиці»", async () => {
    const out = await compareTableRows(deps(existing), "h", {
      accountId: ACCOUNT,
      rows: asRows(updated, updatedPrints),
    });
    expect(out.rows).toEqual([
      { row: 1, kind: "changed", of: "t1", field: "amount", take: "sheet", yourChange: false },
      { row: 2, kind: "unchanged", of: "t4" },
      { row: 3, kind: "new" },
      { row: 4, kind: "new" },
    ]);
    expect(out.missing.map((m) => m.transactionId)).toEqual(["t2", "t3"]);
    expect(out.counts).toEqual({ all: 6, changed: 1, new: 2, missing: 2, unchanged: 1 });
    expect(out.known).toBe(4);
  });

  it("IMP-04@main-flows AC8: a row that differs in two fields is «Новий» and its old row «Зниклий»", async () => {
    const twice = [sheet("2025-03-04", "1.11", "Synthetic Employer bonus")];
    const out = await compareTableRows(deps(existing), "h", {
      accountId: ACCOUNT,
      rows: asRows(twice, fingerprintRows(twice)),
    });
    expect(out.rows).toEqual([{ row: 1, kind: "new" }]);
    expect(out.missing.map((m) => m.transactionId)).toContain("t1");
  });

  it("IMP-04@main-flows FR 4: a field changed by hand keeps «Як є» with «ваша зміна»; the bank's value «З банку»", async () => {
    const byHand = existing.map((t, i) => (i === 0 ? { ...t, manualFields: ["amount"] } : t));
    const [row] = (
      await compareTableRows(deps(byHand), "h", { accountId: ACCOUNT, rows: asRows(updated, updatedPrints) })
    ).rows;
    expect(row).toMatchObject({ kind: "changed", take: "as-is", yourChange: true });
    const merged = existing.map((t, i) => (i === 0 ? { ...t, statementSource: true } : t));
    const [bank] = (
      await compareTableRows(deps(merged), "h", { accountId: ACCOUNT, rows: asRows(updated, updatedPrints) })
    ).rows;
    expect(bank).toMatchObject({ kind: "changed", take: "bank", yourChange: false });
  });

  it("IMP-18@main-flows FR 1: a table never imported before has no known rows — every row «Новий», nothing missing", async () => {
    const out = await compareTableRows(deps([]), "h", {
      accountId: ACCOUNT,
      rows: asRows(updated, updatedPrints),
    });
    expect(out.known).toBe(0);
    expect(out.counts).toEqual({ all: 4, changed: 0, new: 4, missing: 0, unchanged: 0 });
  });

  it("IMP-04@main-flows FR 3: a hidden or merged-away transaction is not a known row (as the apply's plan reads them)", async () => {
    const out = await compareTableRows(
      deps(existing.map((t, i) => (i === 1 ? { ...t, hidden: true } : i === 2 ? { ...t, merged: true } : t))),
      "h",
      { accountId: ACCOUNT, rows: asRows(updated, updatedPrints) },
    );
    expect(out.missing).toEqual([]);
    expect(out.known).toBe(2);
  });

  it("IMP-04@main-flows FR 3: the apply writes only the new rows — the unchanged and the changed one stand for their transactions", async () => {
    const out = await planImport(deps(existing), "h", {
      batchId: "batch-updated",
      accountId: ACCOUNT,
      rows: incoming(updated, updatedPrints),
      sameFileAppliedIn: null,
    });
    expect(out.map((o) => [o.row, o.kind])).toEqual([
      [1, "duplicate"],
      [2, "duplicate"],
      [3, "import"],
      [4, "import"],
    ]);
    expect(out[0]).toMatchObject({ of: "t1" });
    expect(out[1]).toMatchObject({ of: "t4" });
  });

  it("IMP-04@main-flows FR 3: the same table again — every row «без змін», nothing written", async () => {
    const out = await planImport(deps(existing), "h", {
      batchId: "batch-same",
      accountId: ACCOUNT,
      rows: incoming(first, firstPrints),
      sameFileAppliedIn: null,
    });
    expect(out.every((o) => o.kind === "duplicate")).toBe(true);
    const compared = await compareTableRows(deps(existing), "h", {
      accountId: ACCOUNT,
      rows: asRows(first, firstPrints),
    });
    expect(compared.counts).toEqual({ all: 4, changed: 0, new: 0, missing: 0, unchanged: 4 });
  });
});
