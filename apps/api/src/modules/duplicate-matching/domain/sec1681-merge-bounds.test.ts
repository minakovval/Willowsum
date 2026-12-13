import { createHash } from "node:crypto";
import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import {
  AMOUNT_DOUBT_SHARE,
  compareSheet,
  fingerprintRows as fingerprintRowsWith,
  pairSides,
  PlanTooLargeError,
  type MergeSide,
  type SheetRow,
} from "./index.ts";

const fingerprintRows = (rows: readonly SheetRow[]) =>
  fingerprintRowsWith(rows, (t) => createHash("sha256").update(t, "utf8").digest("hex"));

/**
 * Security review of PR #1681 (G5): the read-only plans run inside the API process, so a request of the allowed size
 * must not block the event loop for long or build an unbounded answer; past a bound the plan is refused like
 * `planBatch` (`PlanTooLargeError` → 422 IMPORT_PLAN_TOO_LARGE), and every bound pinned. Also the money boundaries of
 * FR 7 that no test pinned (mutants of the 10 % share, its inclusive edge, and auto pairs of two existing sides).
 * Synthetic data only.
 */
const ACC = "00000000-0000-4000-8000-0000000000a1";
const UAH = (a: string) => Money.of(a, "UAH");

const side = (id: string, amount: string, date: string, extra: Partial<MergeSide> = {}): MergeSide => ({
  id,
  accountId: ACC,
  amount: UAH(amount),
  date,
  sources: ["manual"],
  ...extra,
});

describe("sec1681: bounds of the merge and re-import plans", () => {
  it("pairSides: 1 000 identical rows against 1 000 identical transactions is refused, not a 10⁶-pair answer", () => {
    const sides: MergeSide[] = [];
    for (let i = 0; i < 1000; i++) sides.push(side(`t${String(i).padStart(4, "0")}`, "-10.00", "2026-03-01"));
    for (let i = 1; i <= 1000; i++)
      sides.push(side(`row:${i}`, "-10.00", "2026-03-01", { sources: ["statement"], incoming: true }));
    expect(() => pairSides(sides)).toThrow(PlanTooLargeError);
  });

  it("compareSheet: 5 000 rows against 5 000 known rows answers in well under 2 s (no pairwise scan of every known row)", () => {
    const rows = Array.from({ length: 5000 }, (_, i) => ({
      accountId: ACC,
      date: "2026-03-01",
      amount: UAH(`-${i + 1}.00`),
      description: "синтетичний опис",
      category: null,
    }));
    const fps = fingerprintRows(rows);
    // Known rows of other occurrences: none is a candidate, so the answer is all «Нові» and all «Зниклі».
    const known = fps.map((f, i) => ({
      transactionId: `k${i}`,
      accountId: ACC,
      fingerprint: f.replace(/:\d+$/, ":2"),
    }));
    const started = performance.now();
    const result = compareSheet(
      fps.map((f, i) => ({ row: i + 1, accountId: ACC, fingerprint: f })),
      known,
    );
    expect(result.counts).toEqual({ all: 10000, changed: 0, new: 5000, missing: 5000, unchanged: 0 });
    expect(performance.now() - started).toBeLessThan(2000);
  }, 60_000);

  it("pairSides: the same answer, in the same order, whatever the order of the sides (the windowed scan keeps it)", () => {
    const sides: MergeSide[] = [
      side("t1", "-100.00", "2026-03-01"),
      side("t2", "-100.00", "2026-03-05", { sources: ["table"] }),
      side("t3", "-95.00", "2026-03-02"),
      side("row:1", "-100.00", "2026-03-03", { sources: ["statement"], incoming: true }),
      side("row:2", "-100.00", "2026-03-09", { sources: ["statement"], incoming: true }),
      side("row:3", "100.00", "2026-03-02", { sources: ["statement"], incoming: true }),
    ];
    const plan = pairSides(sides);
    expect(pairSides([...sides].reverse())).toEqual(plan);
    expect(plan.doubtful.map((d) => `${d.first}|${d.second}`)).toEqual(
      [...plan.doubtful.map((d) => `${d.first}|${d.second}`)].sort(),
    );
  });
});

describe("sec1681: money edges of FR 7 (mutants that survived the PR's suites)", () => {
  it("the doubt share is 10 % of the larger absolute amount, inclusive", () => {
    expect(AMOUNT_DOUBT_SHARE).toBe("0.1");
    const at = pairSides([
      side("t1", "-100.00", "2026-03-01"),
      side("row:1", "-90.00", "2026-03-01", { sources: ["statement"], incoming: true }),
    ]);
    expect(at.doubtful).toEqual([
      expect.objectContaining({ first: "row:1", second: "t1", reason: "amount", defaultKeep: "both" }),
    ]);
    expect(at.doubtful[0]!.amountDifference!.toJSON()).toEqual({ amount: "-10", currency: "UAH" });
    const beyond = pairSides([
      side("t1", "-100.00", "2026-03-01"),
      side("row:1", "-89.99", "2026-03-01", { sources: ["statement"], incoming: true }),
    ]);
    expect(beyond.doubtful).toEqual([]);
    expect(beyond.unpaired).toEqual(["row:1"]);
  });

  it("two transactions already in the account are never paired automatically by a plan", () => {
    const plan = pairSides([
      side("t1", "-100.00", "2026-03-01"),
      side("t2", "-100.00", "2026-03-01", { sources: ["statement"] }),
    ]);
    expect(plan).toEqual({ auto: [], doubtful: [], unpaired: [] });
  });
});
