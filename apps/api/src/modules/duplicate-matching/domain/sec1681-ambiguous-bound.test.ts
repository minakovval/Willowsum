import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { MERGE_DOUBTFUL_MAX, pairSides, PlanTooLargeError, type MergeSide } from "./index.ts";

/**
 * Confirmation of PR #1681 (be7366fd): the early bound on ambiguous pairs in `pairSides` refuses exactly what the
 * late `doubtful` bound refuses — nothing under the limit, everything over it. Synthetic data only.
 */
const ACC = "00000000-0000-4000-8000-0000000000a1";
const pad = (i: number) => String(i).padStart(4, "0");
const side = (id: string, amount: string, date: string, extra: Partial<MergeSide> = {}): MergeSide => ({
  id,
  accountId: ACC,
  amount: Money.of(amount, "UAH"),
  date,
  sources: ["manual"],
  ...extra,
});

/** `existing` × `incoming` sides with the same amount and date: every pair is «ambiguous». */
const block = (existing: number, incoming: number): MergeSide[] => [
  ...Array.from({ length: existing }, (_, i) => side(`t${pad(i)}`, "-10.00", "2026-03-01")),
  ...Array.from({ length: incoming }, (_, i) =>
    side(`row:${pad(i)}`, "-10.00", "2026-03-01", { sources: ["statement"], incoming: true }),
  ),
];

/** Sides that are not ambiguous doubtful pairs: two existing groups with several exact candidates, one auto pair. */
const extras: MergeSide[] = [
  ...["e1", "e2", "e3"].map((id) => side(`x${id}`, "-77.00", "2026-05-01")),
  ...["f1", "f2", "f3"].map((id) => side(`x${id}`, "-77.00", "2026-05-01", { sources: ["table"] })),
  side("u1", "-55.00", "2026-07-01"),
  side("row:u1", "-55.00", "2026-07-01", { sources: ["statement"], incoming: true }),
];

describe("sec1681: the early bound on ambiguous pairs", () => {
  it("accepts exactly MERGE_DOUBTFUL_MAX ambiguous pairs, with existing-only groups and an auto pair beside them", () => {
    expect(MERGE_DOUBTFUL_MAX).toBe(10_000);
    const plan = pairSides([...block(100, 100), ...extras]);
    expect(plan.doubtful).toHaveLength(MERGE_DOUBTFUL_MAX);
    expect(plan.doubtful.every((d) => d.reason === "ambiguous")).toBe(true);
    expect(plan.auto).toEqual([{ first: "row:u1", second: "u1" }]);
  });

  it("refuses one ambiguous pair over the limit", () => {
    expect(() => pairSides([...block(100, 101), ...extras])).toThrow(PlanTooLargeError);
  });

  it("refuses a large ambiguous plan fast, whichever side holds the larger id", () => {
    const started = performance.now();
    expect(() => pairSides(block(1000, 1000))).toThrow(PlanTooLargeError);
    const swapped = block(1000, 1000).map((s) => ({
      ...s,
      id: s.id.startsWith("t") ? `a${s.id}` : `z${s.id}`,
    }));
    expect(() => pairSides(swapped)).toThrow(PlanTooLargeError);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
