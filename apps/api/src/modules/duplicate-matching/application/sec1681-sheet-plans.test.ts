import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { planBankMerge, type SheetCandidate, type SheetPlanDeps } from "./index.ts";

/**
 * Security review of PR #1681 (G5): the transactions a merge plan never offers as a partner (FR 5: a transaction
 * already merged, hidden, rolled back or not posted takes no partner). The PR's suites let these filters go unnoticed
 * (mutants survived). Synthetic data, a fake `ImportCandidates`.
 */
const HOUSEHOLD = "00000000-0000-4000-8000-0000000000b1";
const ACC = "00000000-0000-4000-8000-0000000000b2";

const candidate = (id: string, extra: Partial<SheetCandidate> = {}): SheetCandidate =>
  ({
    transactionId: id,
    accountId: ACC,
    amount: Money.of("-40.00", "UAH"),
    date: "2026-04-02",
    description: "синтетичний",
    balanceAfter: null,
    status: "posted",
    source: "manual",
    importBatchId: null,
    hidden: false,
    transfer: false,
    matched: false,
    merged: false,
    sheetFingerprint: null,
    statementSource: false,
    manualFields: [],
    ...extra,
  }) as SheetCandidate;

const deps = (rows: readonly SheetCandidate[]): SheetPlanDeps => ({
  importCandidates: { page: async () => rows },
});

const plan = (rows: readonly SheetCandidate[]) =>
  planBankMerge(deps(rows), HOUSEHOLD, {
    accountId: ACC,
    kind: "statement",
    rows: [{ row: 1, date: "2026-04-02", amount: Money.of("-40.00", "UAH") }],
  });

describe("sec1681: a merge plan offers only live, posted, unmerged transactions", () => {
  it("a plain manual one pairs automatically (the control)", async () => {
    expect((await plan([candidate("00000000-0000-4000-8000-0000000000c1")])).auto).toEqual([
      { first: "00000000-0000-4000-8000-0000000000c1", second: "row:1" },
    ]);
  });

  it.each([
    ["hidden", { hidden: true }],
    ["merged into another", { merged: true }],
    ["not posted", { status: "pending" }],
    ["a reversed «Невдала» record", { bankStatus: "failed" }],
  ] as const)("a %s transaction takes no partner", async (_name, extra) => {
    const result = await plan([
      candidate("00000000-0000-4000-8000-0000000000c1", extra as Partial<SheetCandidate>),
    ]);
    expect(result).toEqual({ auto: [], doubtful: [], unpaired: ["row:1"] });
  });
});
