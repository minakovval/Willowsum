import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { planImport } from "../../duplicate-matching/index.ts";

/**
 * IMP-14@PoC FR 4, AC2: the corrected rows come back as an ordinary import and go through the same duplicate plan; the
 * same file a second time gives duplicates only. In memory; synthetic rows.
 */
const HOUSEHOLD = "00000000-0000-4000-8000-0000000000a1";
const ACCOUNT = "00000000-0000-4000-8000-0000000000ac";
const fixed = [
  { row: 2, date: "2026-04-15", amount: "-10.56", description: "Виправлено 1" },
  { row: 3, date: "2026-04-16", amount: "-3.00", description: "Виправлено 2" },
  { row: 4, date: "2026-04-17", amount: "-7.12", description: "Виправлено 3" },
];
const incoming = fixed.map((r) => ({
  row: r.row,
  date: r.date,
  amount: Money.of(r.amount, "EUR"),
  description: r.description,
  balance: null,
  status: "posted" as const,
}));

describe("IMP-14@PoC FR 4: the corrected rows are imported by an ordinary import", () => {
  it("IMP-14@PoC AC2: the same file a second time marks all 3 rows as duplicates and creates nothing new", async () => {
    const known = incoming.map((r, i) => ({
      transactionId: `00000000-0000-4000-8000-00000000010${i}`,
      accountId: ACCOUNT,
      amount: r.amount,
      date: r.date,
      description: r.description,
      balanceAfter: null,
      status: "posted" as const,
      source: "imported" as const,
      importBatchId: "00000000-0000-4000-8000-0000000000b1",
      hidden: false,
      transfer: false,
      matched: false,
    }));
    const plan = await planImport({ candidates: { page: async () => known } }, HOUSEHOLD, {
      batchId: "00000000-0000-4000-8000-0000000000b2",
      accountId: ACCOUNT,
      rows: incoming,
      sameFileAppliedIn: null,
    });
    expect(plan.map((o) => o.kind)).toEqual(["duplicate", "duplicate", "duplicate"]);
  });

  it("IMP-14@PoC AC2: with nothing imported yet the same rows are new: the plan is the ordinary one, no special case for the file's origin", async () => {
    const plan = await planImport({ candidates: { page: async () => [] } }, HOUSEHOLD, {
      batchId: "00000000-0000-4000-8000-0000000000b2",
      accountId: ACCOUNT,
      rows: incoming,
      sameFileAppliedIn: null,
    });
    expect(plan.map((o) => o.kind)).toEqual(["import", "import", "import"]);
  });
});
