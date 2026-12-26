import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { planBatch, type KnownTransaction } from "./index.ts";

const row = { row: 1, date: "2026-04-15", amount: Money.of("-20.00", "EUR"), description: "Synthetic hotel" };
const known = (status: "posted" | "pending", bankStatus: "processing" | null): KnownTransaction => ({
  ...row,
  transactionId: "held",
  accountId: "acc",
  balanceAfter: null,
  status,
  bankStatus,
  source: "imported",
  importBatchId: "old",
  hidden: false,
  transfer: false,
  matched: false,
});
const plan = (t: KnownTransaction) =>
  planBatch({
    batchId: "new",
    accountId: "acc",
    rows: [],
    failed: [{ ...row, balance: null, status: "posted" }],
    existing: [t],
    sameFileAppliedIn: null,
  });

describe("IMP-01@engine FR 3: a «Невдала» row and the status of the «в обробці» one", () => {
  it.each(["posted", "pending"] as const)(
    "IMP-01@engine, AC 5: reverses a processing one kept as %s",
    (status) => {
      expect(plan(known(status, "processing"))).toMatchObject([{ kind: "revert", reverts: "held" }]);
    },
  );

  it("IMP-01@engine, edge case 1: a waiting one the bank did not mark is not reversed", () => {
    expect(plan(known("pending", null))).toEqual([]);
  });
});
