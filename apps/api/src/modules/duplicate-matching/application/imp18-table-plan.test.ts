import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import type { IncomingRow, KnownTransaction } from "../domain/index.ts";
import { planImport, type PlanDeps } from "./index.ts";

/**
 * IMP-18@main-flows FR 1, IMP-04@main-flows FR 5, FR 6 (acceptance scenario 4, #1761): the transactions of the user's
 * table carry their fingerprints now, so a statement imported after the table merges with them; the rows of another
 * table are no statement — two table sides never pair, and such a file is planned as before (by the key), the re-import
 * by fingerprints being its own step (IMP-04 FR 3). Synthetic data.
 */
const ACCOUNT = "acc";
const UAH = (a: string) => Money.of(a, "UAH");
const tableTx = (id: string, amount: string, date: string, description: string): KnownTransaction => ({
  transactionId: id,
  accountId: ACCOUNT,
  amount: UAH(amount),
  date,
  description,
  balanceAfter: null,
  status: "posted",
  source: "imported",
  importBatchId: "batch-table",
  hidden: false,
  transfer: false,
  matched: false,
  sheetFingerprint: `s1:aaaaaaaaaa:${date.replaceAll("-", "")}:bbbbbbbbbb:cccccccccc:dddddddddd:1`,
  statementSource: false,
});
const incoming = (
  row: number,
  amount: string,
  date: string,
  description: string,
  print?: string,
): IncomingRow => ({
  row,
  amount: UAH(amount),
  date,
  description,
  balance: null,
  status: "posted",
  ...(print ? { sheetFingerprint: print } : {}),
});
const deps = (existing: KnownTransaction[]): PlanDeps => ({
  candidates: { page: async () => existing },
});
const plan = (rows: IncomingRow[], existing: KnownTransaction[]) =>
  planImport(deps(existing), "h", {
    batchId: "batch-new",
    accountId: ACCOUNT,
    rows,
    sameFileAppliedIn: null,
  });

const existing = [
  tableTx("t1", "-120.00", "2025-03-04", "Synthetic Market"),
  tableTx("t2", "-48.50", "2025-03-06", "Synthetic Cafe"),
];

describe("IMP-04@main-flows scenario 4: a statement after the table", () => {
  it("IMP-04@main-flows FR 5: the statement's rows with the table's amount within ±3 days merge with the table's transactions, whatever their text", async () => {
    const out = await plan(
      [
        incoming(1, "-120.00", "2025-03-05", "Bank Synthetic Market"),
        incoming(2, "-48.50", "2025-03-06", "Bank Synthetic Cafe"),
        incoming(3, "-55.55", "2025-03-06", "Bank Synthetic New row"),
      ],
      existing,
    );
    expect(out.map((o) => o.kind)).toEqual(["merge", "merge", "import"]);
    expect(out[0]).toMatchObject({ with: "t1" });
    expect(out[1]).toMatchObject({ with: "t2" });
  });

  it("IMP-04@main-flows FR 7: an amount one unit off is no merge — written, with the doubtful pair kept for the decision", async () => {
    const [o] = await plan([incoming(1, "-47.50", "2025-03-06", "Bank Synthetic Cafe")], existing);
    expect(o).toMatchObject({ kind: "import", doubtful: [{ with: "t2", reason: "amount" }] });
  });

  it("IMP-18@main-flows FR 1: the rows of another table (with fingerprints) are planned as before — the same row is a duplicate by the key, never a merge of two table sides", async () => {
    const out = await plan(
      [
        incoming(1, "-120.00", "2025-03-04", "Synthetic Market", "s1:x:20250304:y:z:w:1"),
        incoming(2, "-48.50", "2025-03-05", "Synthetic Cafe", "s1:x:20250305:y:z:w:1"),
      ],
      existing,
    );
    expect(out[0]).toMatchObject({ kind: "duplicate", of: "t1" });
    expect(out[0]).not.toHaveProperty("merge");
    expect(out[1]!.kind).not.toBe("merge");
    expect(out[1]).not.toHaveProperty("doubtful");
  });
});
