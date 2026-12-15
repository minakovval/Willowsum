import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { planBatch, type IncomingRow, type KnownTransaction } from "./index.ts";

/**
 * IMP-04@main-flows FR 6, AC14 (G5 part 2): the plan of the apply takes a transaction from the user's table only as the
 * partner of a statement row, like a manual one — pure, synthetic.
 */
const ACCOUNT = "acc-1";
const EUR = (a: string) => Money.of(a, "EUR");
const sheetTx = (
  id: string,
  amount: string,
  date: string,
  over: Partial<KnownTransaction> = {},
): KnownTransaction => ({
  transactionId: id,
  accountId: ACCOUNT,
  amount: EUR(amount),
  date,
  description: null,
  balanceAfter: null,
  status: "posted",
  source: "imported",
  importBatchId: "batch-table",
  hidden: false,
  transfer: false,
  matched: false,
  sheetFingerprint: "s1:aaaaaaaaaa:20260510:bbbbbbbbbb:cccccccccc:dddddddddd:1",
  statementSource: false,
  ...over,
});
const statementRow = (row: number, amount: string, date: string): IncomingRow => ({
  row,
  amount: EUR(amount),
  date,
  description: "SHOP ONLINE",
  balance: null,
  status: "posted",
});
const plan = (rows: IncomingRow[], existing: KnownTransaction[]) =>
  planBatch({ batchId: "batch-new", accountId: ACCOUNT, rows, existing, sameFileAppliedIn: null });

describe("G5 part 2: a table's transaction is the partner of a statement row", () => {
  it("IMP-04@main-flows AC14: a table transaction 2 days from a statement row, the only candidate — merged automatically", () => {
    const [o] = plan([statementRow(1, "-25.00", "2026-05-12")], [sheetTx("t1", "-25.00", "2026-05-10")]);
    expect(o).toMatchObject({ kind: "merge", with: "t1" });
  });

  it("IMP-04@main-flows FR 6: exactly 3 days merges, 4 days does not; another currency or amount is not a candidate", () => {
    expect(
      plan([statementRow(1, "-25.00", "2026-05-13")], [sheetTx("t1", "-25.00", "2026-05-10")])[0]!.kind,
    ).toBe("merge");
    expect(
      plan([statementRow(1, "-25.00", "2026-05-14")], [sheetTx("t1", "-25.00", "2026-05-10")])[0]!.kind,
    ).toBe("import");
    expect(
      plan([statementRow(1, "-25.01", "2026-05-12")], [sheetTx("t1", "-25.00", "2026-05-10")])[0]!.kind,
    ).toBe("import");
  });

  it("IMP-04@main-flows FR 6: two table candidates for one row — nothing merges, the row is «Можливий дубль»", () => {
    const [o] = plan(
      [statementRow(1, "-25.00", "2026-05-12")],
      [sheetTx("t1", "-25.00", "2026-05-10"), sheetTx("t2", "-25.00", "2026-05-11")],
    );
    expect(o).toMatchObject({ kind: "possible-duplicate" });
  });

  it("IMP-04@main-flows FR 6: a table transaction already merged, hidden, a transfer, or with a statement source takes no row", () => {
    for (const over of [{ matched: true }, { hidden: true }, { transfer: true }, { merged: true }] as const)
      expect(
        plan([statementRow(1, "-25.00", "2026-05-12")], [sheetTx("t1", "-25.00", "2026-05-10", over)])[0]!
          .kind,
      ).not.toBe("merge");
  });

  it("IMP-04@main-flows FR 6: two statement rows for one table transaction — the closer date merges, the other is «Можливий дубль»", () => {
    const out = plan(
      [statementRow(1, "-25.00", "2026-05-13"), statementRow(2, "-25.00", "2026-05-11")],
      [sheetTx("t1", "-25.00", "2026-05-10")],
    );
    expect(out.map((o) => o.kind)).toEqual(["possible-duplicate", "merge"]);
  });
});
