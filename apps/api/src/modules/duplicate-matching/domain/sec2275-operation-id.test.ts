import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { operationKey } from "../index.ts";
import { planBatch, withDoubts, type IncomingRow, type KnownTransaction } from "./index.ts";

/**
 * Security review of #2275 (IMP-18@import FR 4): the survivors of the mutation run, and the pending / failed paths where
 * an operation identifier is not honoured yet. Synthetic data.
 */
const FITID = operationKey("FITID-000001")!;
const OTHER = operationKey("FITID-000002")!;

const row = (n: number, over: Partial<IncomingRow> = {}): IncomingRow => ({
  row: n,
  date: "2026-06-12",
  amount: Money.of("-3.50", "EUR"),
  description: "Synthetic coffee",
  balance: null,
  status: "posted",
  ...over,
});
const known = (id: string, over: Partial<KnownTransaction> = {}): KnownTransaction => ({
  transactionId: id,
  accountId: "acc",
  amount: Money.of("-3.50", "EUR"),
  date: "2026-06-12",
  description: "Synthetic coffee",
  balanceAfter: null,
  status: "posted",
  source: "imported",
  importBatchId: "old",
  hidden: false,
  transfer: false,
  matched: false,
  ...over,
});
const plan = (rows: readonly IncomingRow[], existing: readonly KnownTransaction[]) =>
  withDoubts(
    "acc",
    rows,
    existing,
    planBatch({ batchId: "new", accountId: "acc", rows, existing, sameFileAppliedIn: null }),
  );

const processing = { bankStatus: "processing" as const };

describe("IMP-18@import FR 4: guards of the operation identifier (security review of #2275)", () => {
  it("IMP-18@import FR 4: a posted row replaces the «в обробці» one with its identifier and amount, never its duplicate", () => {
    expect(
      plan([row(1, { operationKey: FITID })], [known("a", { ...processing, operationKey: FITID })]),
    ).toEqual([{ row: 1, occurrence: 1, kind: "replace", replaces: "a" }]);
  });

  it("IMP-18@import FR 4: a «в обробці» one with the identifier and another amount is no doubtful pair", () => {
    const out = plan(
      [row(1, { operationKey: FITID, amount: Money.of("-9.00", "EUR") })],
      [known("a", { ...processing, operationKey: FITID })],
    );
    expect(out).toEqual([{ row: 1, occurrence: 1, kind: "import" }]);
  });

  it("IMP-18@import FR 4: the pair by the identifier stays beside a pair with a manual one", () => {
    const [o] = plan(
      [row(1, { operationKey: FITID, amount: Money.of("-100.00", "EUR") })],
      [
        known("a", { operationKey: FITID }),
        known("m", { source: "manual", importBatchId: null, amount: Money.of("-101.00", "EUR") }),
      ],
    );
    expect(o!.doubtful!.map((d) => d.with)).toEqual(["a", "m"]);
  });

  it("IMP-18@import FR 4: the record of a «Невдала» row is never the duplicate of a row with its identifier", () => {
    const out = plan(
      [row(1, { operationKey: FITID })],
      [known("a", { bankStatus: "failed", status: "pending", hidden: true, operationKey: FITID })],
    );
    expect(out.map((o) => o.kind)).toEqual(["import"]);
  });

  it("IMP-18@import FR 4: a posted row with the identifier and amount of a «в обробці» one outside the replacement window replaces it", () => {
    for (const date of ["2026-06-07", "2026-06-25"]) {
      const out = plan(
        [row(1, { operationKey: FITID, date })],
        [known("a", { ...processing, operationKey: FITID })],
      );
      expect(out).toEqual([{ row: 1, occurrence: 1, kind: "replace", replaces: "a" }]);
    }
  });

  it("IMP-18@import FR 4: a «Невдала» row never reverses a «в обробці» one with another identifier", () => {
    const out = planBatch({
      batchId: "new",
      accountId: "acc",
      rows: [],
      failed: [row(1, { operationKey: OTHER })],
      existing: [known("a", { ...processing, operationKey: FITID })],
      sameFileAppliedIn: null,
    });
    expect(out).toEqual([]);
  });
});
