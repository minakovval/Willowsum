import { createHash } from "node:crypto";
import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { compareSheet, fingerprintRows, pairSides, PlanTooLargeError, type MergeSide } from "./index.ts";
const sha256Hex = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/**
 * Security confirmation of PR #1681: the work caps of the two plans (MERGE_WORK_MAX, SHEET_WORK_MAX) are what bounds
 * the CPU of a request when the answer itself stays small; the round-1 tests pin only the doubtful-pairs cap and the
 * index. Synthetic data only.
 */
const ACC = "00000000-0000-4000-8000-0000000000e1";

describe("sec1681: work caps of the merge and re-import plans", () => {
  it("pairSides: 4 500 transactions of one day and amount, with no doubtful pair to answer, are refused by the work cap", () => {
    const sides: MergeSide[] = [];
    for (let i = 0; i < 4500; i++)
      sides.push({
        id: `t${String(i).padStart(5, "0")}`,
        accountId: ACC,
        amount: Money.of("-10.00", "UAH"),
        date: "2026-03-01",
        sources: ["manual"],
      });
    sides.push({
      id: "row:1",
      accountId: ACC,
      amount: Money.of("-10.00", "EUR"),
      date: "2026-03-01",
      sources: ["statement"],
      incoming: true,
    });
    expect(() => pairSides(sides)).toThrow(PlanTooLargeError);
  }, 60_000);

  it("compareSheet: 1 500 rows each one field away from 2 000 known rows are refused by the work cap", () => {
    const row = (i: number) => ({
      accountId: ACC,
      date: "2026-03-01",
      amount: Money.of(`-${i}.00`, "UAH"),
      description: "синтетичний опис",
      category: null,
    });
    const known = fingerprintRows(
      Array.from({ length: 2000 }, (_, i) => row(i + 1)),
      sha256Hex,
    ).map((fingerprint, i) => ({
      transactionId: `k${i}`,
      accountId: ACC,
      fingerprint,
    }));
    const incoming = fingerprintRows(
      Array.from({ length: 1500 }, (_, i) => row(i + 5001)),
      sha256Hex,
    ).map((fingerprint, i) => ({
      row: i + 1,
      accountId: ACC,
      fingerprint,
    }));
    expect(() => compareSheet(incoming, known)).toThrow(PlanTooLargeError);
  }, 60_000);
});
