import { describe, expect, it } from "vitest";
import { Money } from "@willowsum/domain-kernel";
import { PlanTooLargeError, type PlanRequest, type RowOutcome } from "../../duplicate-matching/index.ts";
import { writtenIfConsented } from "./review-rows.ts";

// IMP-05@main-flows FR 12 (#2545): the second plan behind «імпортувати все одно». Synthetic data.

const rows: PlanRequest["rows"] = [
  {
    row: 3,
    date: "2026-03-16",
    amount: Money.of("-5.00", "EUR"),
    description: "Книга",
    balance: null,
    status: "posted",
    filled: true,
  },
];
const read = { accountId: "acc", rows, sameFileAppliedIn: null };
const held: readonly RowOutcome[] = [{ row: 3, occurrence: 1, kind: "duplicate", of: "tx-1" }];

describe("IMP-05@main-flows FR 12: which held rows a consent would write", () => {
  it("IMP-05@main-flows FR 12, AC13: a second plan too large offers nothing", async () => {
    const tooLarge = () => Promise.reject(new PlanTooLargeError());
    await expect(writtenIfConsented(read, held, tooLarge)).resolves.toEqual(new Set());
  });

  it("IMP-05@main-flows FR 12, AC13: another error of the second plan is not hidden", async () => {
    const broken = () => Promise.reject(new Error("synthetic"));
    await expect(writtenIfConsented(read, held, broken)).rejects.toThrow("synthetic");
  });
});
