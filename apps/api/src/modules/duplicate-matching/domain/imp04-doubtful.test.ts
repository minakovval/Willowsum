import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { planBatch, withDoubts, type IncomingRow, type KnownTransaction } from "./index.ts";

/**
 * IMP-04@main-flows FR 7, AC12 (G5 part 3): of the rows of a statement written as new transactions, the doubtful pairs
 * with a table's or a manual transaction of the account — pure. Synthetic data only.
 */
const ACC = "00000000-0000-4000-8000-0000000000a1";
const EUR = (a: string) => Money.of(a, "EUR");

const known = (
  id: string,
  amount: string,
  date: string,
  over: Partial<KnownTransaction> = {},
): KnownTransaction => ({
  transactionId: id,
  accountId: ACC,
  amount: EUR(amount),
  date,
  description: null,
  balanceAfter: null,
  status: "posted",
  source: "imported",
  importBatchId: "b0",
  hidden: false,
  transfer: false,
  matched: false,
  sheetFingerprint: "fp:spotify-0001",
  statementSource: false,
  ...over,
});
const row = (n: number, amount: string, date: string): IncomingRow => ({
  row: n,
  date,
  amount: EUR(amount),
  description: `ROW ${n}`,
  balance: null,
  status: "posted",
});
const plan = (rows: IncomingRow[], existing: KnownTransaction[]) =>
  withDoubts(
    ACC,
    rows,
    existing,
    planBatch({ batchId: "b1", accountId: ACC, rows, existing, sameFileAppliedIn: null }),
  );

describe("IMP-04@main-flows AC12: doubtful pairs of the rows written as new transactions", () => {
  it("IMP-04@main-flows AC12: a table's −9,99 EUR and the row −10,99 EUR of the same day — the row is a new transaction with a doubtful «amount» pair", () => {
    const out = plan([row(1, "-10.99", "2025-10-05")], [known("t1", "-9.99", "2025-10-05")]);
    expect(out).toEqual([
      { row: 1, occurrence: 1, kind: "import", doubtful: [{ with: "t1", reason: "amount" }] },
    ]);
  });

  it("IMP-04@main-flows FR 7: the same amount 5 days apart is doubtful by «date»; 3 days apart merges and is not doubtful", () => {
    const far = plan([row(1, "-25.00", "2026-05-15")], [known("t1", "-25.00", "2026-05-10")]);
    expect(far[0]).toMatchObject({ kind: "import", doubtful: [{ with: "t1", reason: "date" }] });
    const near = plan([row(1, "-25.00", "2026-05-13")], [known("t1", "-25.00", "2026-05-10")]);
    expect(near[0]).toMatchObject({ kind: "merge", with: "t1" });
    expect(near[0]).not.toHaveProperty("doubtful");
  });

  it("IMP-04@main-flows FR 7: a manual transaction is a partner too; a statement transaction, a hidden, a merged and another account's are not", () => {
    const rows = [row(1, "-10.99", "2025-10-05")];
    const manual = known("m1", "-9.99", "2025-10-05", { source: "manual", sheetFingerprint: null });
    expect(plan(rows, [manual])[0]).toMatchObject({ doubtful: [{ with: "m1", reason: "amount" }] });
    const none = [
      known("s1", "-9.99", "2025-10-05", { sheetFingerprint: null, statementSource: true }),
      known("h1", "-9.99", "2025-10-05", { hidden: true }),
      known("g1", "-9.99", "2025-10-05", { merged: true }),
      known("a1", "-9.99", "2025-10-05", { accountId: "00000000-0000-4000-8000-0000000000a2" }),
    ];
    expect(plan(rows, none)[0]).not.toHaveProperty("doubtful");
  });

  it("IMP-04@main-flows FR 7: a refund of the same size and a transfer are doubtful, with their reasons", () => {
    const refund = plan([row(1, "40.00", "2025-10-05")], [known("t1", "-40.00", "2025-10-05")]);
    expect(refund[0]).toMatchObject({ doubtful: [{ with: "t1", reason: "refund" }] });
    const transfer = plan(
      [row(1, "-40.00", "2025-10-05")],
      [known("t1", "-40.00", "2025-10-05", { transfer: true })],
    );
    expect(transfer[0]).toMatchObject({ doubtful: [{ with: "t1", reason: "transfer" }] });
  });

  it("IMP-04@main-flows FR 7: a row far from every table row, with another amount, has no pair", () => {
    const out = plan([row(1, "-80.00", "2025-10-05")], [known("t1", "-9.99", "2025-10-05")]);
    expect(out[0]).not.toHaveProperty("doubtful");
  });

  it("IMP-04@main-flows FR 7: a window too dense for the merge scan gives no pairs and does not refuse the import", () => {
    const existing = Array.from({ length: 4500 }, (_, i) =>
      known(`t${String(i).padStart(5, "0")}`, "-10.00", "2026-03-01", {
        source: "manual",
        sheetFingerprint: null,
      }),
    );
    const rows = [row(1, "-10.50", "2026-03-01")];
    const out = withDoubts(ACC, rows, existing, [{ row: 1, occurrence: 1, kind: "import" }]);
    expect(out).toEqual([{ row: 1, occurrence: 1, kind: "import" }]);
  }, 60_000);
});
